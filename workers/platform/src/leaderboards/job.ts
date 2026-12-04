// The `leaderboards` cron job (src/jobs.ts). Each tick:
//   1. Read new rows of the indexer's change feed (indexed_txs by rowid): which vaults settled,
//      which tickets landed in vaults that had already settled (backfill), and which new tails
//      to check for links. Mark the boards those touch dirty. Advance the cursor.
//   2. Rebuild up to MAX_REBUILDS dirty global boards, oldest change first.
// About 4 to 7 D1 calls per tick. Off unless FEATURE_LEADERBOARDS = "on".
import type { Job } from "../jobs";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { findLinks, flagStatements, type TailPair } from "./flags";
import { parsePeriod, PERIOD_KINDS, periodAt } from "./periods";
import { GLOBAL, keysAt, markDirty, rebuildBoard } from "./rebuild";

/** Change-feed rows read per tick. */
export const FEED_PAGE = 500;
/** Boards rebuilt per tick (each is two D1 calls). */
export const MAX_REBUILDS = 2;
/** The all-time board reads every settled ticket, so it is rebuilt at most this often. */
export const MIN_SECS_BETWEEN: Record<string, number> = { all: 900 };
/** Once an hour the open boards are rebuilt anyway (late results filled in by reconcile). */
export const REFRESH_SECS = 3600;

export const enabled = (env: Pick<Env, "FEATURE_LEADERBOARDS">) =>
  env.FEATURE_LEADERBOARDS === "on";

const CURSOR = "feed";

interface FeedResult {
  marked: number;
  flagged: number;
  done: boolean;
}

/** Step 1: read the change feed once, mark boards dirty, check new tails for links. */
export async function readFeed(db: D1Database, now: number): Promise<FeedResult> {
  const cur = await db
    .prepare("SELECT last_rowid, last_signature FROM board_cursor WHERE name = ?")
    .bind(CURSOR)
    .first<{ last_rowid: number; last_signature: string | null }>();
  let from = cur?.last_rowid ?? 0;
  const keys = new Set<string>();

  const WINDOW = `WITH x AS (SELECT rowid AS rid, signature FROM indexed_txs WHERE rowid > ?1 ORDER BY rowid LIMIT ?2)`;
  const reads = [
    db
      .prepare(`${WINDOW} SELECT MAX(rid) AS last_rid, COUNT(*) AS n,
        (SELECT signature FROM x ORDER BY rid DESC LIMIT 1) AS last_sig FROM x`)
      .bind(from, FEED_PAGE),
    db
      .prepare(`${WINDOW}
        SELECT r.closed_at AS at FROM x JOIN rounds r ON r.closed_sig = x.signature
        WHERE r.state = 1 AND r.closed_at IS NOT NULL
        UNION
        SELECT r.closed_at FROM x JOIN tickets t ON t.entry_sig = x.signature
          JOIN rounds r ON r.address = t.round
        WHERE r.state = 1 AND r.closed_at IS NOT NULL`)
      .bind(from, FEED_PAGE),
    db
      .prepare(`${WINDOW}
        SELECT DISTINCT t.owner, t.poster FROM x JOIN tickets t ON t.entry_sig = x.signature
        WHERE t.poster IS NOT NULL AND t.owner IS NOT NULL AND t.poster <> t.owner`)
      .bind(from, FEED_PAGE),
    db.prepare("SELECT signature FROM indexed_txs WHERE rowid = ?").bind(from),
  ];
  const [win, times, tails, check] = await db.batch(reads);
  const w = (win?.results?.[0] ?? { last_rid: null, n: 0, last_sig: null }) as {
    last_rid: number | null;
    n: number;
    last_sig: string | null;
  };
  // The read model was reset (scripts/reindex.mjs): start over and recompute every open board.
  const atCursor = (check?.results?.[0] as { signature: string } | undefined)?.signature ?? null;
  if (cur && from > 0 && atCursor !== cur.last_signature) {
    log("warn", "leaderboards.feed_reset", { from });
    await db.batch([
      db.prepare("DELETE FROM board_cursor WHERE name = ?").bind(CURSOR),
      ...markDirty(db, GLOBAL, keysAt(now), now),
    ]);
    return { marked: PERIOD_KINDS.length, flagged: 0, done: false };
  }
  if (!w.last_rid) return { marked: 0, flagged: 0, done: true };

  for (const r of (times?.results ?? []) as { at: number }[])
    for (const k of keysAt(r.at)) keys.add(k);
  const pairs = (tails?.results ?? []) as TailPair[];
  const flags = await findLinks(db, pairs);
  if (flags.length > 0) {
    // New exclusions change the boards those tails count in: the open ones.
    for (const k of keysAt(now)) keys.add(k);
    log("info", "leaderboards.flagged", { pairs: flags.length });
  }
  from = w.last_rid;
  await db.batch([
    ...flagStatements(db, flags, now),
    ...markDirty(db, GLOBAL, keys, now),
    db
      .prepare(
        `INSERT INTO board_cursor (name, last_rowid, last_signature, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET last_rowid = excluded.last_rowid,
           last_signature = excluded.last_signature, updated_at = excluded.updated_at`,
      )
      .bind(CURSOR, from, w.last_sig, now),
  ]);
  return { marked: keys.size, flagged: flags.length, done: w.n < FEED_PAGE };
}

/** Step 2: rebuild the dirty global boards that are due. Returns the keys rebuilt. */
export async function rebuildDue(
  db: D1Database,
  now: number,
  max = MAX_REBUILDS,
): Promise<string[]> {
  // Open boards get an hourly refresh even without new transactions.
  const open = PERIOD_KINDS.map((k) => periodAt(k, now).key);
  const { results } = await db
    .prepare(
      `SELECT period_key, computed_at, dirty FROM board_meta
       WHERE scope = ?1 AND (dirty = 1 OR (period_key IN (SELECT value FROM json_each(?2))
                                           AND computed_at < ?3))
       ORDER BY COALESCE(dirty_since, computed_at) LIMIT 50`,
    )
    .bind(GLOBAL, JSON.stringify(open), now - REFRESH_SECS)
    .all<{ period_key: string; computed_at: number | null; dirty: number }>();
  const done: string[] = [];
  for (const row of results) {
    if (done.length >= max) break;
    const wait = MIN_SECS_BETWEEN[row.period_key.split(":")[0] as string] ?? 0;
    if (row.computed_at !== null && now - row.computed_at < wait) continue;
    const period = parsePeriod(row.period_key, now);
    if (!period) continue;
    await rebuildBoard(db, GLOBAL, period, { now });
    done.push(row.period_key);
  }
  return done;
}

export const leaderboardsJob: Job = {
  name: "leaderboards",
  async run(env, _ctx, scheduledTime) {
    if (!enabled(env)) return;
    const now = Math.floor(scheduledTime / 1000);
    await readFeed(env.DB, now);
    const rebuilt = await rebuildDue(env.DB, now);
    if (rebuilt.length > 0) log("info", "leaderboards.rebuilt", { boards: rebuilt });
  },
};
