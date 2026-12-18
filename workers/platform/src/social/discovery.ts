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
  // player_stats comes with profiles-stats; until it lands, rank from settled tickets, quietly.
  const hasStats = await db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'player_stats'")
    .first();
  if (!hasStats) {
    await db.batch([clear, db.prepare(fromTickets).bind(since, now)]);
    return;
  }
  try {
    await db.batch([clear, db.prepare(withStats).bind(since, now)]);
  } catch (err) {
    if (!missingTable(err)) throw err;
    await db.batch([clear, db.prepare(fromTickets).bind(since, now)]);
  }
}

/** Retry a failed night no sooner than this, so a broken step doesn't run every minute. */
const NIGHTLY_RETRY_SECS = 600;

/**
 * The nightly run, checked only during 03:00 UTC. "nightly" records the last night that finished
 * every step; "nightly_try" the last attempt, so a failed night is retried every 10 minutes for
 * the rest of the hour.
 */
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
    const { results } = await env.DB.prepare(
      "SELECT name, value FROM social_state WHERE name IN ('nightly', 'nightly_try')",
    ).all<{ name: string; value: number }>();
    const state = new Map(results.map((r) => [r.name, r.value]));
    if ((state.get("nightly") ?? 0) >= dayStart) return;
    if (now - (state.get("nightly_try") ?? 0) < NIGHTLY_RETRY_SECS) return;
    const save = (name: string) =>
      env.DB.prepare(
        `INSERT INTO social_state (name, value) VALUES (?, ?)
         ON CONFLICT(name) DO UPDATE SET value = excluded.value`,
      )
        .bind(name, now)
        .run();
    await save("nightly_try");
    if (await runNightly(env.DB, now)) await save("nightly");
  },
};

/** Runs every step even when one fails; true only when all of them worked. */
export async function runNightly(db: D1Database, now: number): Promise<boolean> {
  let ok = true;
  for (const [name, step] of [
    ["recount", () => recountFollows(db)],
    ["prune", () => pruneActivities(db, now)],
    ["discovery", () => buildDiscovery(db, now)],
  ] as const) {
    try {
      await step();
    } catch (err) {
      ok = false;
      log("error", "social.nightly_failed", { step: name, err: String(err) });
    }
  }
  return ok;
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

/** Wallets whose profile is private, hides its wallet or opts out of boards: never suggested. */
async function excludedWallets(env: Pick<Env, "DB">, wallets: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const unique = [...new Set(wallets)];
  for (let i = 0; i < unique.length; i += 90) {
    const chunk = unique.slice(i, i + 90);
    const { results } = await env.DB.prepare(
      `SELECT wallet FROM profiles WHERE wallet IN (${chunk.map(() => "?").join(",")})
         AND (profile_visibility = 'private' OR wallet_visibility = 'hidden' OR hide_from_boards = 1)`,
    )
      .bind(...chunk)
      .all<{ wallet: string }>();
    for (const r of results) out.add(r.wallet);
  }
  return out;
}

/** Current rules for a candidate list: blocks, opt-out and profile privacy, read fresh. */
async function stillEligible(
  env: Pick<Env, "DB">,
  viewer: string,
  list: Suggestion[],
): Promise<Suggestion[]> {
  if (!list.length) return list;
  const wallets = list.map((c) => c.wallet);
  const [privacy, blocked, excluded] = await Promise.all([
    getPrivacyMany(env, wallets),
    safety.blockedSet(env, viewer),
    excludedWallets(env, wallets),
  ]);
  return list.filter(
    (c) =>
      !blocked.has(c.wallet) &&
      !excluded.has(c.wallet) &&
      privacy.get(c.wallet)?.appearInSuggestions !== false,
  );
}

/**
 * Friends of friends: people followed by the people you follow, ranked by how many of them do,
 * over at most 1,000 edges; topped up from discovery. Excludes you, people you already follow
 * or asked to follow, blocked either way, anyone who opted out, private or hidden-wallet
 * profiles, and never reads the follows of someone who hid their following list. The cache keeps
 * the ranking, not the verdict: every read checks the rules again.
 */
export async function suggestionsFor(env: Pick<Env, "DB">, viewer: string): Promise<Suggestion[]> {
  const hit = suggestCache.get(viewer);
  if (hit && Date.now() - hit.at < SUGGEST_TTL_MS) return stillEligible(env, viewer, hit.value);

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
           AND NOT EXISTS (SELECT 1 FROM privacy_settings ps
                           WHERE ps.wallet = follows.follower AND ps.show_following = 0)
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
  const value = (await stillEligible(env, viewer, candidates)).slice(0, SUGGESTIONS);
  if (suggestCache.size > 2_000) suggestCache.clear();
  suggestCache.set(viewer, { at: Date.now(), value });
  return value;
}

export const clearSuggestionCache = () => suggestCache.clear();
