// Owned by workstream: social-graph. Popular players, suggestions and the nightly job.
// Discovery is precomputed once a night into `player_discovery` (one query to read). Suggestions
// are friends of friends computed on request over at most 1,000 follow edges, cached 5 minutes
// per viewer, topped up from the discovery list. No AI. Research: feed-ranking-and-discovery.md.
import type { Env } from "../lib/env";
import type { Job } from "../jobs";
import { log } from "../lib/log";
import { safety } from "./deps";
import { followingIds, getPrivacyMany } from "./graph";

export const DISCOVERY_SIZE = 200;
export const MIN_CALLS = 20;
export const SUGGESTIONS = 10;
const EDGE_SAMPLE = 1_000;
const SUGGEST_TTL_MS = 5 * 60_000;
const ACTIVITY_KEEP_SECS = 14 * 86_400;
const NIGHTLY_HOUR_UTC = 3;

const missingTable = (err: unknown) => /no such table/i.test(String(err));

// ---------------------------------------------------------------------------------------------
// Nightly: recount, prune, rebuild discovery

/** Recount follow_counts from the edges; writes only rows that drifted. */
export async function recountFollows(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(
      `INSERT INTO follow_counts (wallet, followers, following, requests)
       SELECT w, SUM(fr), SUM(fg), SUM(rq) FROM (
         SELECT followee AS w, status = 'active' AS fr, 0 AS fg, status = 'pending' AS rq FROM follows
         UNION ALL
         SELECT follower AS w, 0, status = 'active', 0 FROM follows
       ) WHERE true GROUP BY w
       ON CONFLICT(wallet) DO UPDATE SET
         followers = excluded.followers, following = excluded.following, requests = excluded.requests
       WHERE followers != excluded.followers OR following != excluded.following
          OR requests != excluded.requests`,
    ),
    db.prepare(
      `UPDATE follow_counts SET followers = 0, following = 0, requests = 0
       WHERE followers + following + requests > 0
         AND wallet NOT IN (SELECT follower FROM follows UNION SELECT followee FROM follows)`,
    ),
  ]);
}

/** Feed reads 72 h; rows are kept 14 days, then deleted in pages. */
export async function pruneActivities(db: D1Database, now: number): Promise<void> {
  await db
    .prepare(
      `DELETE FROM activities WHERE id IN
         (SELECT id FROM activities WHERE created_at < ? ORDER BY created_at LIMIT 5000)`,
    )
    .bind(now - ACTIVITY_KEEP_SECS)
    .run();
}

const RANK = "ORDER BY gained DESC, followers DESC, accuracy DESC, calls DESC, w";
const excludedProfile = (
  wallet: string,
) => `EXISTS (SELECT 1 FROM profiles p WHERE p.wallet = ${wallet}
  AND (p.profile_visibility = 'private' OR p.wallet_visibility = 'hidden' OR p.hide_from_boards = 1))`;

/**
 * Top 200 by followers gained in 7 days, with at least 20 calls, not private and not opted out.
 * Uses profiles-stats' player_stats (calls, correct) when it exists, otherwise plain ticket
 * counts from the indexer (5 calls a ticket, no accuracy).
 */
export async function buildDiscovery(db: D1Database, now: number): Promise<void> {
  const since = now - 7 * 86_400;
  const common = `
    gained AS (SELECT followee AS w, COUNT(*) AS g FROM follows
               WHERE status = 'active' AND created_at > ?1 GROUP BY followee)`;
  const select = (cand: string) => `
    WITH ${common}, cand AS (${cand}),
    ranked AS (
      SELECT c.w, COALESCE(fc.followers, 0) AS followers, COALESCE(g.g, 0) AS gained,
             c.calls, c.accuracy
      FROM cand c
      LEFT JOIN gained g ON g.w = c.w
      LEFT JOIN follow_counts fc ON fc.wallet = c.w
      LEFT JOIN privacy_settings ps ON ps.wallet = c.w
      WHERE COALESCE(ps.appear_in_suggestions, 1) = 1 AND NOT ${excludedProfile("c.w")}
    )
    INSERT INTO player_discovery (rank, wallet, followers, gained_7d, calls, accuracy, built_at)
    SELECT ROW_NUMBER() OVER (${RANK}), w, followers, gained, calls, accuracy, ?2
    FROM ranked ${RANK} LIMIT ${DISCOVERY_SIZE}`;
  const withStats = select(
    `SELECT wallet AS w, calls, CAST(correct AS REAL) / calls AS accuracy
     FROM player_stats WHERE calls >= ${MIN_CALLS}`,
  );
  const fromTickets = select(
    `SELECT owner AS w, COUNT(*) * 5 AS calls, NULL AS accuracy FROM tickets
     WHERE owner IS NOT NULL AND outcome IN ('won', 'lost')
     GROUP BY owner HAVING COUNT(*) * 5 >= ${MIN_CALLS}`,
  );
  const clear = db.prepare("DELETE FROM player_discovery");
  try {
    await db.batch([clear, db.prepare(withStats).bind(since, now)]);
  } catch (err) {
    if (!missingTable(err)) throw err;
    await db.batch([clear, db.prepare(fromTickets).bind(since, now)]);
  }
}

/** Has the nightly run happened since today's 03:00 UTC? Only checked during that hour. */
export const socialNightly: Job = {
  name: "social-nightly",
  async run(env: Env, _ctx: ExecutionContext, scheduledTime: number) {
    if (env.FEATURE_SOCIAL_GRAPH !== "on") return;
    const at = new Date(scheduledTime);
    if (at.getUTCHours() !== NIGHTLY_HOUR_UTC) return;
    const now = Math.floor(scheduledTime / 1000);
    const dayStart = Math.floor(
      Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()) / 1000,
    );
    const last = await env.DB.prepare(
      "SELECT value FROM social_state WHERE name = 'nightly'",
    ).first<{
      value: number;
    }>();
    if ((last?.value ?? 0) >= dayStart) return;
    // Mark first so a failing step doesn't retry every minute for the rest of the hour.
    await env.DB.prepare(
      `INSERT INTO social_state (name, value) VALUES ('nightly', ?)
       ON CONFLICT(name) DO UPDATE SET value = excluded.value`,
    )
      .bind(now)
      .run();
    await runNightly(env.DB, now);
  },
};

export async function runNightly(db: D1Database, now: number): Promise<void> {
  for (const [name, step] of [
    ["recount", () => recountFollows(db)],
    ["prune", () => pruneActivities(db, now)],
    ["discovery", () => buildDiscovery(db, now)],
  ] as const) {
    try {
      await step();
    } catch (err) {
      log("error", "social.nightly_failed", { step: name, err: String(err) });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Reads

export interface DiscoveryRow {
  rank: number;
  wallet: string;
  followers: number;
  gained_7d: number;
  calls: number;
  accuracy: number | null;
}

export async function discoveryList(env: Pick<Env, "DB">, limit = 50): Promise<DiscoveryRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT d.rank, d.wallet, d.followers, d.gained_7d, d.calls, d.accuracy
     FROM player_discovery d LEFT JOIN privacy_settings ps ON ps.wallet = d.wallet
     WHERE COALESCE(ps.appear_in_suggestions, 1) = 1 AND NOT ${excludedProfile("d.wallet")}
     ORDER BY d.rank LIMIT ?`,
  )
    .bind(limit)
    .all<DiscoveryRow>();
  return results;
}

export interface Suggestion {
  wallet: string;
  /** People you follow who follow them; 0 for a pick from the popular list. */
  shared: number;
}

const suggestCache = new Map<string, { at: number; value: Suggestion[] }>();

export function forgetSuggestions(viewer: string) {
  suggestCache.delete(viewer);
}

/**
 * Friends of friends: people followed by the people you follow, ranked by how many of them do,
 * over at most 1,000 edges; topped up from discovery. Excludes you, people you already follow
 * or asked to follow, blocked either way and anyone who opted out.
 */
export async function suggestionsFor(env: Pick<Env, "DB">, viewer: string): Promise<Suggestion[]> {
  const hit = suggestCache.get(viewer);
  if (hit && Date.now() - hit.at < SUGGEST_TTL_MS) {
    const [privacy, blocked] = await Promise.all([
      getPrivacyMany(
        env,
        hit.value.map((c) => c.wallet),
      ),
      safety.blockedSet(env, viewer),
    ]);
    return hit.value.filter(
      (c) => !blocked.has(c.wallet) && privacy.get(c.wallet)?.appearInSuggestions !== false,
    );
  }

  const [followed, blocked, requested] = await Promise.all([
    followingIds(env, viewer),
    safety.blockedSet(env, viewer),
    env.DB.prepare("SELECT followee FROM follows WHERE follower = ? AND status = 'pending'")
      .bind(viewer)
      .all<{ followee: string }>(),
  ]);
  const skip = new Set([
    viewer,
    ...followed,
    ...blocked,
    ...requested.results.map((r) => r.followee),
  ]);

  const candidates: Suggestion[] = [];
  const sample = followed.slice(0, 98);
  if (sample.length) {
    const { results } = await env.DB.prepare(
      `SELECT followee AS wallet, COUNT(*) AS shared FROM (
         SELECT followee FROM follows
         WHERE follower IN (${sample.map(() => "?").join(",")}) AND status = 'active'
         LIMIT ?)
       GROUP BY followee ORDER BY shared DESC, followee LIMIT ?`,
    )
      .bind(...sample, EDGE_SAMPLE, SUGGESTIONS * 6)
      .all<Suggestion>();
    for (const r of results) if (!skip.has(r.wallet)) candidates.push(r);
  }
  if (candidates.length < SUGGESTIONS * 3) {
    for (const r of await discoveryList(env, 60)) {
      if (!skip.has(r.wallet) && !candidates.some((c) => c.wallet === r.wallet)) {
        candidates.push({ wallet: r.wallet, shared: 0 });
      }
    }
  }
  const privacy = await getPrivacyMany(
    env,
    candidates.map((c) => c.wallet),
  );
  const value = candidates
    .filter((c) => privacy.get(c.wallet)?.appearInSuggestions !== false)
    .slice(0, SUGGESTIONS);
  if (suggestCache.size > 2_000) suggestCache.clear();
  suggestCache.set(viewer, { at: Date.now(), value });
  return value;
}

export const clearSuggestionCache = () => suggestCache.clear();
