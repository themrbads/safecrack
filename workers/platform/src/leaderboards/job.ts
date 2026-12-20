// The `leaderboards` cron job (src/jobs.ts). Each tick:
//   1. Read new rows of the indexer's change feed (indexed_txs by rowid): which vaults settled
//      (mark that UTC day dirty), which tickets landed in vaults that had already settled
//      (backfill, same), and which new tails to check for links. Advance the cursor.
//   2. Rebuild up to MAX_REBUILDS dirty global boards that are due, oldest change first. A dirty
//      day is first read from tickets into board_daily (refreshDay); when that changed anything,
//      the week, month and all-time boards holding it are marked dirty and rebuild later from
//      board_daily, throttled (THROTTLE_SECS). Boards that need days not read yet read one first.
// About 4 to 8 D1 calls per tick. Off unless FEATURE_LEADERBOARDS = "on".
import type { Job } from "../jobs";
import { log } from "../lib/log";
import {
  daysOfPairs,
  findLinks,
  flagStatements,
  pruneFaucetStatement,
  type TailPair,
} from "./flags";
import { parsePeriod, PERIOD_KINDS, type PeriodKind, periodAt } from "./periods";
import { GLOBAL, keysAt, markDirty, missingDay, rebuildBoard, refreshDay } from "./rebuild";
import { enabledFor } from "./switch";

/** Change-feed rows read per tick. */
export const FEED_PAGE = 500;
/**
 * Boards rebuilt per tick (a dirty day also reads its tickets first). One: the tick's 10 ms of
 * CPU is shared with the indexer and every other job, and a rebuild ranks every wallet on seven
 * metrics. A settle dirties four boards, so they are all current within four ticks.
 */
export const MAX_REBUILDS = 1;
/**
 * Fewest seconds between two rebuilds of one board. Vaults settle every 15 minutes, so week,
 * month and all-time never need to rebuild more often than that.
 */
export const THROTTLE_SECS: Record<PeriodKind, number> = {
  day: 300,
  week: 900,
  month: 900,
  all: 900,
};
/** Once an hour the open boards are rebuilt anyway (late results filled in by reconcile). */
export const REFRESH_SECS = 3600;

export const enabled = enabledFor;

const CURSOR = "feed";
const HIDDEN_CURSOR = "hidden";

interface FeedResult {
  marked: number;
  flagged: number;
  done: boolean;
}

const dayKeyOf = (unixSec: number) => periodAt("day", unixSec).key;

/** Step 1: read the change feed once, mark days dirty, check new tails for links. */
export async function readFeed(db: D1Database, now: number): Promise<FeedResult> {
  const cur = await db
    .prepare("SELECT last_rowid, last_signature FROM board_cursor WHERE name = ?")
    .bind(CURSOR)
    .first<{ last_rowid: number; last_signature: string | null }>();
  let from = cur?.last_rowid ?? 0;
  const keys = new Set<string>();

  const WINDOW = `WITH x AS (SELECT rowid AS rid, signature FROM indexed_txs WHERE rowid > ?1 ORDER BY rowid LIMIT ?2)`;
  // CROSS JOIN and `+r.state` make SQLite start from the small feed page. Left to itself it starts
  // from every settled round, which reads the whole history on each run (test/read-cost.test.ts).
  const reads = [
    db
      .prepare(`${WINDOW} SELECT MAX(rid) AS last_rid, COUNT(*) AS n,
        (SELECT signature FROM x ORDER BY rid DESC LIMIT 1) AS last_sig FROM x`)
      .bind(from, FEED_PAGE),
    db
      .prepare(`${WINDOW}
        SELECT r.closed_at AS at FROM x CROSS JOIN rounds r ON r.closed_sig = x.signature
        WHERE +r.state = 1 AND r.closed_at IS NOT NULL
        UNION
        SELECT r.closed_at FROM x CROSS JOIN tickets t ON t.entry_sig = x.signature
          CROSS JOIN rounds r ON r.address = t.round
        WHERE +r.state = 1 AND r.closed_at IS NOT NULL`)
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
  // The read model was reset (scripts/reindex.mjs): start over, forget which days were read, and
  // let the missing-day catch-up read them again.
  const atCursor = (check?.results?.[0] as { signature: string } | undefined)?.signature ?? null;
  if (cur && from > 0 && atCursor !== cur.last_signature) {
    log("warn", "leaderboards.feed_reset", { from });
    await db.batch([
      db.prepare("DELETE FROM board_cursor WHERE name = ?").bind(CURSOR),
      db.prepare("DELETE FROM board_days"),
      ...markDirty(db, GLOBAL, keysAt(now), now),
    ]);
    return { marked: PERIOD_KINDS.length, flagged: 0, done: false };
  }
  if (!w.last_rid) return { marked: 0, flagged: 0, done: true };

  for (const r of (times?.results ?? []) as { at: number }[]) keys.add(dayKeyOf(r.at));
  const pairs = (tails?.results ?? []) as TailPair[];
  const flags = await findLinks(db, pairs);
  if (flags.length > 0) {
    // New exclusions change the days those tails count in, closed ones too.
    for (const d of await daysOfPairs(db, flags)) keys.add(dayKeyOf(d));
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

interface Due {
  period_key: string;
  computed_at: number | null;
}

/**
 * Step 2: rebuild the dirty global boards that are due. Two small reads in one batch: boards
 * marked dirty (partial index) and the four open boards that haven't been rebuilt for an hour.
 * Returns the keys rebuilt.
 */
export async function rebuildDue(
  db: D1Database,
  now: number,
  max = MAX_REBUILDS,
): Promise<string[]> {
  const open = PERIOD_KINDS.map((k) => periodAt(k, now).key);
  const [dirtyRes, staleRes, hiddenRes, sigRes] = await db.batch([
    db
      .prepare(
        `SELECT period_key, computed_at FROM board_meta
         WHERE dirty = 1 AND scope = ?1 ORDER BY dirty_since LIMIT 20`,
      )
      .bind(GLOBAL),
    db
      .prepare(
        `SELECT period_key, computed_at FROM board_meta
         WHERE scope = ?1 AND period_key IN (SELECT value FROM json_each(?2))
           AND computed_at < ?3`,
      )
      .bind(GLOBAL, JSON.stringify(open), now - REFRESH_SECS),
    db.prepare(
      "SELECT COUNT(*) AS n, COALESCE(SUM(updated_at), 0) AS s FROM profiles WHERE hide_from_boards = 1",
    ),
    db
      .prepare("SELECT last_rowid, last_signature FROM board_cursor WHERE name = ?")
      .bind(HIDDEN_CURSOR),
  ]);
  const queue = new Map<string, Due>();
  for (const r of (dirtyRes?.results ?? []) as Due[]) queue.set(r.period_key, r);
  for (const r of (staleRes?.results ?? []) as Due[]) queue.set(r.period_key, r);

  // Someone opted out of (or back into) the boards: the open boards re-filter on their next run.
  const hid = (hiddenRes?.results?.[0] ?? { n: 0, s: 0 }) as { n: number; s: number };
  const sig = `${hid.n}:${hid.s}`;
  const seen = sigRes?.results?.[0] as { last_signature: string } | undefined;
  if (seen && seen.last_signature !== sig) {
    for (const key of open)
      if (!queue.has(key)) queue.set(key, { period_key: key, computed_at: null });
    await db.batch(markDirty(db, GLOBAL, open, now));
  }
  if (!seen || seen.last_signature !== sig) {
    await db
      .prepare(
        `INSERT INTO board_cursor (name, last_rowid, last_signature, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET last_rowid = excluded.last_rowid,
           last_signature = excluded.last_signature, updated_at = excluded.updated_at`,
      )
      .bind(HIDDEN_CURSOR, hid.n, sig, now)
      .run();
  }

  const done: string[] = [];
  // Days first (they feed the others), then week, month, all-time.
  const order = [...queue.values()].sort(
    (a, b) => rank(a.period_key) - rank(b.period_key) || a.period_key.localeCompare(b.period_key),
  );
  for (const row of order) {
    if (done.length >= max) break;
    const period = parsePeriod(row.period_key, now);
    if (!period) continue;
    if (row.computed_at !== null && now - row.computed_at < THROTTLE_SECS[period.kind]) continue;
    if (period.kind === "day") {
      await refreshDay(db, period.start, now);
    } else {
      // Every settled day in the board must be in board_daily first; read one missing day per
      // slot and come back to this board on a later tick.
      const gap = await missingDay(db, period.start, period.end);
      if (gap !== null) {
        await refreshDay(db, gap, now, true);
        done.push(dayKeyOf(gap));
        continue;
      }
    }
    await rebuildBoard(db, GLOBAL, period, { now });
    done.push(row.period_key);
  }
  return done;
}

const rank = (key: string) => PERIOD_KINDS.indexOf(key.split(":")[0] as PeriodKind);

/** True in the first minute of each hour (the cron ticks every minute), for hourly chores. */
export const hourly = (now: number) => Math.floor(now / 60) % 60 === 0;

export const leaderboardsJob: Job = {
  name: "leaderboards",
  due: (minute) => minute === 0 || minute % 5 === 3,
  async run(env, _ctx, scheduledTime) {
    if (!enabled(env)) return;
    const now = Math.floor(scheduledTime / 1000);
    await readFeed(env.DB, now);
    const rebuilt = await rebuildDue(env.DB, now);
    if (rebuilt.length > 0) log("info", "leaderboards.rebuilt", { boards: rebuilt });
    // Hourly: delete network buckets nobody can match any more (one indexed DELETE).
    if (hourly(now)) await pruneFaucetStatement(env.DB, now).run();
  },
};
