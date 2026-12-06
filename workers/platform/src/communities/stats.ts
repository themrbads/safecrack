// Owned by workstream: communities. The stats rollup (F5.3.25), the trending snapshot for
// discovery (F5.7.02), and the community leaderboard feeder (F5.3.24, P10.13).
//
// Rollup: every 15 minutes, a pass over communities active in the last 8 days, 50 per tick with
// a cursor, a handful of grouped queries per page and one db.batch of upserts. Run twice on the
// same data it writes the same rows. Posts come from discussions' `posts` table when it exists.
import { trendingScore } from "@safecrack/shared/communities";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { memberIds } from "./policy";
import { boardEngineReady, rebuildCommunityBoard } from "./deps";

export const STATS_EVERY_SECS = 15 * 60;
export const STATS_PAGE = 50;
export const TRENDING_TOP = 50;
const WEEK = 7 * 86_400;

export async function readJobState(env: Pick<Env, "DB">): Promise<Map<string, string>> {
  const { results } = await env.DB.prepare("SELECT name, value FROM community_job_state").all<{
    name: string;
    value: string;
  }>();
  return new Map(results.map((r) => [r.name, r.value]));
}

export const setState = (db: D1Database, name: string, value: string, now: number) =>
  db
    .prepare(
      `INSERT INTO community_job_state (name, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (name) DO UPDATE SET value = ?2, updated_at = ?3`,
    )
    .bind(name, value, now);

const tableCache = new Map<string, boolean>();
export async function tableExists(db: D1Database, name: string): Promise<boolean> {
  const hit = tableCache.get(name);
  if (hit) return true;
  const r = await db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1")
    .bind(name)
    .first();
  if (r) tableCache.set(name, true);
  return !!r;
}

interface PostAgg {
  scope_id: string;
  author: string;
  posts: number;
  reactions: number;
}

export interface StatsRow {
  community_id: string;
  members: number;
  joined_7d: number;
  active_7d: number;
  posts_7d: number;
  events_upcoming: number;
  attended_7d: number;
  top_contributors: string;
  trending_score: number;
}

/** Compute stats for a page of communities (pure reads). */
export async function computeStats(
  env: Pick<Env, "DB">,
  page: { id: string; member_count: number; created_at: number }[],
  now: number,
): Promise<StatsRow[]> {
  if (!page.length) return [];
  const ids = page.map((p) => p.id);
  const marks = ids.map((_, i) => `?${i + 3}`).join(",");
  const reads = [
    env.DB.prepare(
      `SELECT community_id, COUNT(*) AS n FROM community_members
       WHERE community_id IN (${marks}) AND status = 'active' AND joined_at >= ?1 AND ?2 = ?2
       GROUP BY community_id`,
    ).bind(now - WEEK, now, ...ids),
    env.DB.prepare(
      `SELECT community_id,
         SUM(CASE WHEN ends_at > ?2 THEN 1 ELSE 0 END) AS upcoming,
         SUM(CASE WHEN starts_at >= ?1 AND starts_at <= ?2 THEN rsvp_count ELSE 0 END) AS attended
       FROM community_events
       WHERE community_id IN (${marks}) AND status = 'scheduled' AND ends_at >= ?1
       GROUP BY community_id`,
    ).bind(now - WEEK, now, ...ids),
  ];
  const hasPosts = await tableExists(env.DB as D1Database, "posts");
  if (hasPosts) {
    // Discussions' posts: scope_kind 'community', scope_id the community id. Five posts per
    // member per day count at most, so one account can't flood the trending score.
    reads.push(
      env.DB.prepare(
        `SELECT scope_id, author, MIN(COUNT(*), 35) AS posts,
           SUM(COALESCE(reaction_count, 0)) AS reactions
         FROM posts
         WHERE scope_kind = 'community' AND scope_id IN (${marks}) AND created_at >= ?1
           AND deleted_at IS NULL AND COALESCE(held, 0) = 0 AND ?2 = ?2
         GROUP BY scope_id, author`,
      ).bind(now - WEEK, now, ...ids),
    );
  }
  let results: D1Result[];
  try {
    results = await env.DB.batch(reads);
  } catch (err) {
    if (!hasPosts) throw err;
    // posts exists but not in the shape we expect: count without it rather than stop.
    log("warn", "communities.stats_posts_failed", { err: String(err) });
    results = [...(await env.DB.batch(reads.slice(0, 2))), { results: [] } as unknown as D1Result];
  }
  const joined = new Map(
    ((results[0]?.results ?? []) as { community_id: string; n: number }[]).map((r) => [
      r.community_id,
      r.n,
    ]),
  );
  const events = new Map(
    (
      (results[1]?.results ?? []) as { community_id: string; upcoming: number; attended: number }[]
    ).map((r) => [r.community_id, r]),
  );
  const posts = new Map<string, PostAgg[]>();
  for (const r of (results[2]?.results ?? []) as PostAgg[]) {
    const list = posts.get(r.scope_id) ?? [];
    list.push(r);
    posts.set(r.scope_id, list);
  }
  return page.map((p) => {
    const authors = posts.get(p.id) ?? [];
    const posts7d = authors.reduce((s, a) => s + a.posts, 0);
    const joins7d = joined.get(p.id) ?? 0;
    const top = authors
      .map((a) => ({ wallet: a.author, score: a.posts + 2 * a.reactions }))
      .sort((a, b) => b.score - a.score || (a.wallet < b.wallet ? -1 : 1))
      .slice(0, 5);
    const ageDays = (now - p.created_at) / 86_400;
    return {
      community_id: p.id,
      members: p.member_count,
      joined_7d: joins7d,
      active_7d: authors.length,
      posts_7d: posts7d,
      events_upcoming: events.get(p.id)?.upcoming ?? 0,
      attended_7d: events.get(p.id)?.attended ?? 0,
      top_contributors: JSON.stringify(top),
      trending_score: Math.round(trendingScore(joins7d, posts7d, ageDays) * 1000) / 1000,
    };
  });
}

const upsertStats = (db: D1Database, s: StatsRow, now: number) =>
  db
    .prepare(
      `INSERT INTO community_stats (community_id, members, joined_7d, active_7d, posts_7d,
         events_upcoming, attended_7d, top_contributors, trending_score, computed_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
       ON CONFLICT (community_id) DO UPDATE SET members = ?2, joined_7d = ?3, active_7d = ?4,
         posts_7d = ?5, events_upcoming = ?6, attended_7d = ?7, top_contributors = ?8,
         trending_score = ?9, computed_at = ?10`,
    )
    .bind(
      s.community_id,
      s.members,
      s.joined_7d,
      s.active_7d,
      s.posts_7d,
      s.events_upcoming,
      s.attended_7d,
      s.top_contributors,
      s.trending_score,
      now,
    );

/**
 * One tick of the rollup. Starts a pass every 15 minutes, then pages through communities active
 * in the last 8 days. When a pass ends it stores the trending top 50 (public, live) as one row.
 */
export async function runStatsRollup(env: Env, now: number, force = false): Promise<number> {
  const state = await readJobState(env);
  const cursor = state.get("stats:cursor");
  const lastPass = Number(state.get("stats:pass_at") ?? 0);
  if (cursor === undefined && !force && now - lastPass < STATS_EVERY_SECS) return 0;
  const passStart = cursor === undefined ? now : Number(state.get("stats:pass_start") ?? now);
  // Keyset paging on (last_active_at, rowid): the index on last_active_at answers it, and a
  // page never reads the table past what it returns. Cursor "<last_active_at>:<rowid>".
  const [afterAt, afterRow] = (cursor ?? `${passStart - WEEK - 86_400}:0`).split(":").map(Number);
  const { results: page } = await env.DB.prepare(
    `SELECT id, member_count, created_at, last_active_at AS at, rowid AS rid FROM communities
     WHERE (last_active_at, rowid) > (?1, ?2) ORDER BY last_active_at, rowid LIMIT ${STATS_PAGE}`,
  )
    .bind(afterAt, afterRow)
    .all<{ id: string; member_count: number; created_at: number; at: number; rid: number }>();
  const rows = await computeStats(env, page, passStart);
  const writes = rows.map((r) => upsertStats(env.DB, r, now));
  if (page.length === STATS_PAGE) {
    const last = page.at(-1) as { at: number; rid: number };
    writes.push(setState(env.DB, "stats:cursor", `${last.at}:${last.rid}`, now));
    writes.push(setState(env.DB, "stats:pass_start", String(passStart), now));
  } else {
    writes.push(
      env.DB.prepare(
        "DELETE FROM community_job_state WHERE name IN ('stats:cursor', 'stats:pass_start')",
      ),
    );
    writes.push(setState(env.DB, "stats:pass_at", String(now), now));
  }
  await env.DB.batch(writes);
  if (page.length < STATS_PAGE) await storeTrending(env, now);
  return rows.length;
}

/** The trending top 50 as one JSON row (discovery reads it without touching stats rows). */
export async function storeTrending(env: Pick<Env, "DB">, now: number): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT s.community_id FROM community_stats s JOIN communities c ON c.id = s.community_id
     WHERE s.trending_score > 0 AND c.visibility = 'public' AND c.archived_at IS NULL
     ORDER BY s.trending_score DESC, c.member_count DESC LIMIT ${TRENDING_TOP}`,
  ).all<{ community_id: string }>();
  const ids = results.map((r) => r.community_id);
  await setState(env.DB as D1Database, "trending", JSON.stringify(ids), now).run();
  return ids;
}

// ---------- leaderboard feeder ----------

export const BOARD_DAILY_CAP = 50;
export const BOARD_MIN_MEMBERS = 5;
export const BOARD_HOURLY_TOP = 30;
const BOARD_PER_TICK = 2;

/**
 * Rebuild community boards through leaderboards' engine, inside its write budget: communities
 * with 5+ members, the 30 largest at most hourly and the rest daily, only when a member had a
 * settled ticket since the last rebuild, and at most 50 rebuilds a day in total (UTC day counter
 * in community_job_state). Runs every 5 minutes, 2 boards a tick at most.
 */
export async function runBoardFeeder(env: Env, now: number): Promise<string[]> {
  if (!boardEngineReady(env)) return []; // nothing to feed yet: no reads at all
  const day = new Date(now * 1000).toISOString().slice(0, 10);
  const state = await readJobState(env);
  const used = state.get("board:day") === day ? Number(state.get("board:used") ?? 0) : 0;
  if (used >= BOARD_DAILY_CAP) return [];
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.member_count, s.board_rebuilt_at FROM communities c
       LEFT JOIN community_stats s ON s.community_id = c.id
     WHERE c.visibility = 'public' AND c.archived_at IS NULL AND c.member_count >= ?1
     ORDER BY c.member_count DESC, c.id LIMIT 200`,
  )
    .bind(BOARD_MIN_MEMBERS)
    .all<{ id: string; member_count: number; board_rebuilt_at: number | null }>();
  const due = results.filter((r, i) => {
    const every = i < BOARD_HOURLY_TOP ? 3600 : 86_400;
    return r.board_rebuilt_at === null || now - r.board_rebuilt_at >= every;
  });
  const rebuilt: string[] = [];
  let spent = used;
  for (const c of due.slice(0, BOARD_PER_TICK * 3)) {
    if (rebuilt.length >= BOARD_PER_TICK || spent >= BOARD_DAILY_CAP) break;
    const since = c.board_rebuilt_at ?? 0;
    const fresh = await env.DB.prepare(
      `SELECT 1 FROM rounds r
         JOIN tickets t ON t.round = r.address
         JOIN community_members m ON m.community_id = ?1 AND m.wallet = t.owner AND m.status = 'active'
       WHERE r.state = 1 AND r.lock_ts >= ?2 AND r.lock_ts <= ?4
         AND COALESCE(r.closed_at, r.lock_ts) > ?3
       LIMIT 1`,
    )
      // At most the last two days of rounds, even for a board that was never built.
      .bind(c.id, Math.max(since - 2 * 3600, now - 2 * 86_400), since, now)
      .first();
    if (!fresh) {
      // Nothing new settled: the board is current as of now, at no cost to the budget.
      await markBoard(env, c.id, now);
      continue;
    }
    const members = await memberIds(env, c.id);
    const ok = await rebuildCommunityBoard(env, c.id, members, now);
    if (!ok) break; // leaderboards' engine isn't there yet: try again next tick
    spent += 1;
    rebuilt.push(c.id);
    await markBoard(env, c.id, now);
  }
  if (spent !== used) {
    await env.DB.batch([
      setState(env.DB, "board:day", day, now),
      setState(env.DB, "board:used", String(spent), now),
    ]);
  }
  return rebuilt;
}

async function markBoard(env: Pick<Env, "DB">, id: string, now: number) {
  await env.DB.prepare(
    // computed_at 0 marks a row the rollup hasn't filled yet; the page treats it as "no stats".
    `INSERT INTO community_stats (community_id, board_rebuilt_at, computed_at) VALUES (?1, ?2, 0)
     ON CONFLICT (community_id) DO UPDATE SET board_rebuilt_at = ?2`,
  )
    .bind(id, now)
    .run();
}
