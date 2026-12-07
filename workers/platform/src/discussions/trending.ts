// Owned by workstream: discussions. Trending (48 h, every 15 minutes) and popular (7 days, hourly)
// into post_trending, top 30 per scope. ADR 0016, docs/research/trending-ranking.md.
//
// Only distinct accounts count, and only accounts older than an hour that have had nothing held
// or removed in the last 7 days; the author's own engagement never counts. Authors with a held
// or removed post in that window are left out. The run is a pure function of the rows and
// `scheduledTime`, so running it twice for the same tick writes identical rows.
import {
  DISCUSSION_LIMITS as L,
  type ReactionKind,
  TREND_GRAVITY,
  TREND_WINDOW_HOURS,
  trendScore,
  ulidFloor,
  ulidTime,
} from "@safecrack/shared/discussions";
import type { Job } from "../jobs";
import { log } from "../lib/log";
import { chunks, type DiscussionEnv, placeholders, scopeOf } from "./rows";

type Kind = "trending" | "popular";
const TOP = 30;
/** A kept row is rewritten only when its score moved by at least this much (D1 writes are billed). */
const REWRITE_RATIO = 0.1;
/** Candidates scored per run (most engaged first): bounds rows read whatever the traffic. */
const MAX_CANDIDATES = 400;

interface Candidate {
  id: string;
  author: string;
  scope_kind: string;
  scope_id: string;
}

export interface TrendRow {
  kind: Kind;
  scope: string;
  post_id: string;
  score: number;
}

export async function computeTrending(
  env: DiscussionEnv,
  kind: Kind,
  nowMs: number,
): Promise<TrendRow[]> {
  const windowMs = TREND_WINDOW_HOURS[kind] * 3600 * 1000;
  const floor = ulidFloor(nowMs - windowMs);
  const nowSecs = Math.floor(nowMs / 1000);
  const db = env.DB;
  const [cand, flagged] = await db.batch([
    db
      .prepare(
        `SELECT id, author, scope_kind, scope_id FROM posts
         WHERE parent_id IS NULL AND id > ? AND id <= ? AND held = 0
           AND deleted_at IS NULL AND removed_at IS NULL
           AND reaction_count + comment_count + repost_count >= 2
         ORDER BY reaction_count + comment_count + repost_count DESC, id DESC LIMIT ?`,
      )
      .bind(floor, ulidFloor(nowMs + 1), MAX_CANDIDATES),
    db
      .prepare(
        `SELECT DISTINCT author FROM posts WHERE id > ? AND (held = 1 OR removed_at IS NOT NULL)`,
      )
      .bind(ulidFloor(nowMs - 7 * 86_400_000)),
  ]);
  const flaggedSet = new Set(
    ((flagged?.results ?? []) as { author: string }[]).map((r) => r.author),
  );
  const posts = ((cand?.results ?? []) as Candidate[]).filter((p) => !flaggedSet.has(p.author));
  if (!posts.length) return [];

  // Accounts older than an hour at scoring time; joined so new wallets never count.
  const oldEnough = nowSecs - L.newAccountSecs;
  const statements: D1PreparedStatement[] = [];
  // D1 allows 100 bound values per statement: 45 ids per chunk (the repost query uses them twice).
  for (const ids of chunks(
    posts.map((p) => p.id),
    45,
  )) {
    const q = placeholders(ids.length);
    statements.push(
      db
        .prepare(
          `SELECT r.post_id, r.wallet, r.kind FROM reactions r
           JOIN players pl ON pl.wallet = r.wallet
           WHERE r.post_id IN (${q}) AND pl.created_at <= ?`,
        )
        .bind(...ids, oldEnough),
      db
        .prepare(
          `SELECT DISTINCT c.root_id AS post_id, c.author AS wallet FROM posts c
           JOIN players pl ON pl.wallet = c.author
           WHERE c.root_id IN (${q}) AND c.parent_id IS NOT NULL AND c.held = 0
             AND c.deleted_at IS NULL AND c.removed_at IS NULL AND pl.created_at <= ?`,
        )
        .bind(...ids, oldEnough),
      db
        .prepare(
          `SELECT x.post_id, x.wallet FROM (
             SELECT r.post_id, r.wallet FROM reposts r WHERE r.post_id IN (${q})
             UNION
             SELECT quote_id AS post_id, author AS wallet FROM posts
             WHERE quote_id IN (${q}) AND held = 0 AND deleted_at IS NULL AND removed_at IS NULL
           ) x JOIN players pl ON pl.wallet = x.wallet WHERE pl.created_at <= ?`,
        )
        .bind(...ids, ...ids, oldEnough),
    );
  }
  const results = await db.batch(statements);
  const part = (i: number) => results.filter((_, j) => j % 3 === i).flatMap((r) => r.results);
  const [reactions, replies, reposts] = [part(0), part(1), part(2)];

  const author = new Map(posts.map((p) => [p.id, p.author]));
  const counts = (u: boolean) => (row: { post_id: string; wallet: string }) =>
    u && row.wallet !== author.get(row.post_id) && !flaggedSet.has(row.wallet);
  const byPost = <T extends { post_id: string; wallet: string }>(rows: T[]) => {
    const m = new Map<string, Map<string, T>>();
    for (const r of rows.filter(counts(true))) {
      const per = m.get(r.post_id) ?? new Map<string, T>();
      per.set(r.wallet, r);
      m.set(r.post_id, per);
    }
    return m;
  };
  type Wr = { post_id: string; wallet: string };
  const rx = byPost(reactions as (Wr & { kind: ReactionKind })[]);
  const rp = byPost(replies as Wr[]);
  const rs = byPost(reposts as Wr[]);

  const out: TrendRow[] = [];
  for (const p of posts) {
    const score = trendScore(
      {
        reactions: [...(rx.get(p.id)?.values() ?? [])].map((r) => r.kind),
        repliers: rp.get(p.id)?.size ?? 0,
        reposters: rs.get(p.id)?.size ?? 0,
        ageHours: (nowMs - ulidTime(p.id)) / 3_600_000,
      },
      TREND_GRAVITY[kind],
    );
    if (score > 0) out.push({ kind, scope: scopeOf(p), post_id: p.id, score });
  }
  // Top 30 per scope, ties broken by id so the order is stable.
  out.sort((a, b) => b.score - a.score || (a.post_id < b.post_id ? 1 : -1));
  const perScope = new Map<string, number>();
  return out.filter((r) => {
    const n = perScope.get(r.scope) ?? 0;
    perScope.set(r.scope, n + 1);
    return n < TOP;
  });
}

/**
 * Bring a kind's rows up to date with the fewest D1 writes: delete rows that dropped out, insert
 * new ones, and rewrite a kept row only when its score moved by 10% or more. One batch (a
 * transaction), so readers never see a half-written table. A second run with the same input
 * finds nothing to change.
 */
export async function writeTrending(
  env: DiscussionEnv,
  kind: Kind,
  rows: TrendRow[],
  computedAt: number,
): Promise<number> {
  const db = env.DB;
  const { results: old } = await db
    .prepare("SELECT scope, post_id, score FROM post_trending WHERE kind = ?")
    .bind(kind)
    .all<{ scope: string; post_id: string; score: number }>();
  const key = (scope: string, id: string) => `${scope}\u0000${id}`;
  const before = new Map(old.map((r) => [key(r.scope, r.post_id), r.score]));
  const keep = new Set(rows.map((r) => key(r.scope, r.post_id)));
  const gone = old.filter((r) => !keep.has(key(r.scope, r.post_id)));
  const upsert = rows.filter((r) => {
    const was = before.get(key(r.scope, r.post_id));
    return was === undefined || Math.abs(r.score - was) >= REWRITE_RATIO * Math.max(was, 1e-9);
  });
  const statements: D1PreparedStatement[] = [];
  // 40 (scope, post) pairs per DELETE and 20 rows per INSERT keep every statement under D1's
  // 100 bound values.
  for (let i = 0; i < gone.length; i += 40) {
    const part = gone.slice(i, i + 40);
    statements.push(
      db
        .prepare(
          `DELETE FROM post_trending WHERE kind = ? AND (scope, post_id) IN (VALUES ${part
            .map(() => "(?, ?)")
            .join(", ")})`,
        )
        .bind(kind, ...part.flatMap((r) => [r.scope, r.post_id])),
    );
  }
  for (let i = 0; i < upsert.length; i += 20) {
    const part = upsert.slice(i, i + 20);
    statements.push(
      db
        .prepare(
          `INSERT INTO post_trending (kind, scope, post_id, score, computed_at) VALUES ${part
            .map(() => "(?, ?, ?, ?, ?)")
            .join(", ")}
           ON CONFLICT (kind, scope, post_id) DO UPDATE SET score = excluded.score,
             computed_at = excluded.computed_at`,
        )
        .bind(...part.flatMap((r) => [r.kind, r.scope, r.post_id, r.score, computedAt])),
    );
  }
  if (statements.length) await db.batch(statements);
  return gone.length + upsert.length;
}

const isTrendingMinute = (minute: number) => minute % 15 === 0;
const isPopularMinute = (minute: number) => minute % 60 === 30;
/** One read of the posts, one of the old rows and the write, with the counts batch between. */
const TRENDING_CALLS = 6;

export async function runTrending(
  env: DiscussionEnv,
  scheduledTime: number,
  ensureD1?: (calls: number) => void,
): Promise<void> {
  const minute = Math.floor(scheduledTime / 60_000);
  const kinds: Kind[] = [];
  if (isTrendingMinute(minute)) kinds.push("trending");
  if (isPopularMinute(minute)) kinds.push("popular");
  if (kinds.length) ensureD1?.(TRENDING_CALLS * kinds.length);
  for (const kind of kinds) {
    const rows = await computeTrending(env, kind, scheduledTime);
    const written = await writeTrending(env, kind, rows, Math.floor(scheduledTime / 1000));
    log("info", "discussions.trending", { kind, rows: rows.length, written });
  }
}

export const trendingJob: Job = {
  name: "discussions-trending",
  due: (minute) => isTrendingMinute(minute) || isPopularMinute(minute),
  catchUp: () => true,
  // Off with the feature: no reads, no writes.
  run: async (env, _ctx, scheduledTime, budget) => {
    if ((env as DiscussionEnv).FEATURE_DISCUSSIONS !== "on") return;
    await runTrending(
      env as DiscussionEnv,
      scheduledTime,
      budget && ((calls) => budget.d1.require(calls)),
    );
  },
};
