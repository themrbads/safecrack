// Owned by workstream: discussions. Trending (48 h, every 5 minutes) and popular (7 days, hourly)
// into post_trending, top 100 per scope. ADR 0016, docs/research/trending-ranking.md.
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
const TOP = 100;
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
  // Top 100 per scope, ties broken by id so the order is stable.
  out.sort((a, b) => b.score - a.score || (a.post_id < b.post_id ? 1 : -1));
  const perScope = new Map<string, number>();
  return out.filter((r) => {
    const n = perScope.get(r.scope) ?? 0;
    perScope.set(r.scope, n + 1);
    return n < TOP;
  });
}

/** Replace a kind's rows in one batch (a transaction): readers never see a half-written table. */
export async function writeTrending(
  env: DiscussionEnv,
  kind: Kind,
  rows: TrendRow[],
  computedAt: number,
): Promise<void> {
  const db = env.DB;
  const statements = [db.prepare("DELETE FROM post_trending WHERE kind = ?").bind(kind)];
  // Multi-row INSERTs, 20 rows (100 binds) each, to stay under D1's bind limit.
  for (let i = 0; i < rows.length; i += 20) {
    const chunk = rows.slice(i, i + 20);
    statements.push(
      db
        .prepare(
          `INSERT INTO post_trending (kind, scope, post_id, score, computed_at) VALUES ${chunk
            .map(() => "(?, ?, ?, ?, ?)")
            .join(", ")}`,
        )
        .bind(...chunk.flatMap((r) => [r.kind, r.scope, r.post_id, r.score, computedAt])),
    );
  }
  await db.batch(statements);
}

export async function runTrending(env: DiscussionEnv, scheduledTime: number): Promise<void> {
  const minute = Math.floor(scheduledTime / 60_000);
  const kinds: Kind[] = [];
  if (minute % 5 === 0) kinds.push("trending");
  if (minute % 60 === 30) kinds.push("popular");
  for (const kind of kinds) {
    const rows = await computeTrending(env, kind, scheduledTime);
    await writeTrending(env, kind, rows, Math.floor(scheduledTime / 1000));
    log("info", "discussions.trending", { kind, rows: rows.length });
  }
}

export const trendingJob: Job = {
  name: "discussions-trending",
  run: (env, _ctx, scheduledTime) => runTrending(env as DiscussionEnv, scheduledTime),
};
