// Two steps, both writing only what changed and both one db.batch (D1 runs a batch as one
// transaction, so a failure anywhere keeps the previous rows whole):
//   refreshDay    one UTC day of tickets -> board_daily + board_tails; when anything changed, the
//                 week, month and all-time boards holding that day are marked dirty.
//   rebuildBoard  board_daily rows of a period (and optional member list) -> ranked top 200 per
//                 metric in board_entries, plus the board_meta row.
import { LEGS } from "@safecrack/shared";
import {
  type AggRow,
  dayStatements,
  type DayRow,
  periodStatement,
  type TailRow,
  toAgg,
} from "./aggregate";
import { dayOf, type Period, PERIOD_KINDS, periodAt } from "./periods";
import { METRICS, type Metric, MIN_CALLS, rankAll, type RankedRow, TOP_N } from "./ranking";

export const GLOBAL = "global";
/** global | community:<id> | tournament:<id> | team:<id>. */
export const SCOPE_RE = /^(global|(community|tournament|team):[A-Za-z0-9_-]{1,64})$/;

/** Columns a rebuild compares and writes; a row whose columns are all equal is left alone. */
const ROW_COLS = [
  "score",
  "last_slot",
  "calls",
  "correct",
  "tickets",
  "perfect",
  "streak",
] as const;
const DAY_COLS = [
  "tickets",
  "correct",
  "perfect",
  "last_slot",
  "vaults",
  "lead",
  "trail",
  "best",
] as const;

interface StoredRow {
  metric: Metric;
  wallet: string;
  score: number;
  last_slot: number;
  calls: number;
  correct: number;
  tickets: number;
  perfect: number;
  streak: number;
}

export interface RebuildResult {
  scope: string;
  periodKey: string;
  players: number;
  eligible: number;
  written: number;
  deleted: number;
}

/** Wallets that opted out of public boards (profiles-stats' `hide_from_boards`, partial index). */
export const HIDDEN_SQL = "SELECT wallet FROM profiles WHERE hide_from_boards = 1";

/**
 * Recompute a board from board_daily. `members` restricts it to a member list (communities,
 * tournaments and teams call this with theirs); null means every wallet (the global board).
 * Opted-out wallets are left out of the rows but their numbers stay in the totals.
 */
export async function rebuildBoard(
  db: D1Database,
  scope: string,
  period: Period,
  opts: { members?: readonly string[] | null; now: number },
): Promise<RebuildResult> {
  const { now } = opts;
  const [aggRes, oldRes, hiddenRes] = await db.batch([
    periodStatement(db, period, opts.members ?? null),
    db
      .prepare(
        `SELECT metric, wallet, ${ROW_COLS.join(", ")} FROM board_entries
         WHERE scope = ? AND period_key = ?`,
      )
      .bind(scope, period.key),
    db.prepare(HIDDEN_SQL),
  ]);
  const aggs = ((aggRes?.results ?? []) as AggRow[]).map(toAgg);
  const hidden = new Set(((hiddenRes?.results ?? []) as { wallet: string }[]).map((r) => r.wallet));
  const old = new Map<string, StoredRow>();
  for (const r of (oldRes?.results ?? []) as StoredRow[]) old.set(`${r.metric}|${r.wallet}`, r);

  const visible = aggs.filter((a) => !hidden.has(a.wallet));
  const writes: D1PreparedStatement[] = [];
  const keep = new Set<string>();
  const cutoffs: Record<string, number> = {};
  let rowCount = 0;
  for (const metric of METRICS) {
    if (metric === "improved" && period.kind === "all") continue;
    const rows = rankAll(metric, visible).slice(0, TOP_N);
    const last = rows[rows.length - 1];
    if (last) cutoffs[metric] = last.score;
    rowCount += rows.length;
    for (const row of rows) {
      const key = `${metric}|${row.wallet}`;
      keep.add(key);
      const prev = old.get(key);
      const next = toStored(row);
      if (prev && ROW_COLS.every((c) => prev[c] === next[c])) continue;
      writes.push(
        db
          .prepare(
            `INSERT INTO board_entries (scope, period_key, metric, wallet, ${ROW_COLS.join(", ")}, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (scope, period_key, metric, wallet) DO UPDATE SET
               score = excluded.score, last_slot = excluded.last_slot, calls = excluded.calls,
               correct = excluded.correct, tickets = excluded.tickets, perfect = excluded.perfect,
               streak = excluded.streak, updated_at = excluded.updated_at`,
          )
          .bind(scope, period.key, metric, row.wallet, ...ROW_COLS.map((c) => next[c]), now),
      );
    }
  }
  const gone = [...old.keys()].filter((k) => !keep.has(k));
  for (const k of gone) {
    const [metric, wallet] = k.split("|");
    writes.push(
      db
        .prepare(
          "DELETE FROM board_entries WHERE scope = ? AND period_key = ? AND metric = ? AND wallet = ?",
        )
        .bind(scope, period.key, metric, wallet),
    );
  }

  let tickets = 0;
  let correct = 0;
  let eligible = 0;
  for (const a of aggs) {
    tickets += a.tickets;
    correct += a.correct;
    if (a.calls >= MIN_CALLS) eligible++;
  }
  // A change marked after this rebuild started keeps the board dirty for the next tick.
  writes.push(
    db
      .prepare(
        `INSERT INTO board_meta (scope, period_key, computed_at, row_count, players, eligible,
           tickets, calls, correct, cutoffs, dirty, dirty_since, marked_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, NULL, NULL)
         ON CONFLICT (scope, period_key) DO UPDATE SET
           computed_at = excluded.computed_at, row_count = excluded.row_count,
           players = excluded.players, eligible = excluded.eligible, tickets = excluded.tickets,
           calls = excluded.calls, correct = excluded.correct, cutoffs = excluded.cutoffs,
           dirty = CASE WHEN board_meta.marked_at > ?11 THEN 1 ELSE 0 END,
           dirty_since = CASE WHEN board_meta.marked_at > ?11 THEN board_meta.dirty_since END`,
      )
      .bind(
        scope,
        period.key,
        now,
        rowCount,
        aggs.length,
        eligible,
        tickets,
        tickets * LEGS,
        correct,
        JSON.stringify(cutoffs),
        now,
      ),
  );
  await db.batch(writes);
  return {
    scope,
    periodKey: period.key,
    players: aggs.length,
    eligible,
    written: writes.length - 1 - gone.length,
    deleted: gone.length,
  };
}

const toStored = (r: RankedRow) => ({
  score: r.score,
  last_slot: r.lastSlot,
  calls: r.calls,
  correct: r.correct,
  tickets: r.tickets,
  perfect: r.perfect,
  streak: r.streak,
});

/**
 * Read one settled UTC day of tickets into board_daily and board_tails, writing only the rows
 * that changed. When anything changed, the week, month and all-time boards holding the day are
 * marked dirty (`markSelf` also marks the day's own board: for days never built before).
 * Returns how many rows changed.
 */
export async function refreshDay(
  db: D1Database,
  dayStart: number,
  now: number,
  markSelf = false,
): Promise<number> {
  const day = dayOf(dayStart);
  const [dayRes, tailRes, oldDay, oldTails] = await db.batch([
    ...dayStatements(db, dayStart),
    db.prepare(`SELECT wallet, ${DAY_COLS.join(", ")} FROM board_daily WHERE day = ?`).bind(day),
    db.prepare("SELECT poster, tailer FROM board_tails WHERE day = ?").bind(day),
  ]);
  const fresh = new Map(((dayRes?.results ?? []) as DayRow[]).map((r) => [r.wallet, r]));
  const before = new Map(((oldDay?.results ?? []) as DayRow[]).map((r) => [r.wallet, r]));
  const writes: D1PreparedStatement[] = [];
  let changed = 0;
  for (const [wallet, row] of fresh) {
    const prev = before.get(wallet);
    if (prev && DAY_COLS.every((c) => prev[c] === row[c])) continue;
    changed++;
    writes.push(
      db
        .prepare(
          `INSERT INTO board_daily (wallet, day, ${DAY_COLS.join(", ")})
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (wallet, day) DO UPDATE SET
             ${DAY_COLS.map((c) => `${c} = excluded.${c}`).join(", ")}`,
        )
        .bind(wallet, day, ...DAY_COLS.map((c) => row[c])),
    );
  }
  for (const wallet of before.keys()) {
    if (fresh.has(wallet)) continue;
    changed++;
    writes.push(
      db.prepare("DELETE FROM board_daily WHERE wallet = ? AND day = ?").bind(wallet, day),
    );
  }
  const tails = new Set(
    ((tailRes?.results ?? []) as TailRow[]).map((t) => `${t.poster}|${t.tailer}`),
  );
  const oldSet = new Set(
    ((oldTails?.results ?? []) as TailRow[]).map((t) => `${t.poster}|${t.tailer}`),
  );
  for (const k of tails) {
    if (oldSet.has(k)) continue;
    changed++;
    const [poster, tailer] = k.split("|");
    writes.push(
      db
        .prepare("INSERT OR IGNORE INTO board_tails (poster, tailer, day) VALUES (?, ?, ?)")
        .bind(poster, tailer, day),
    );
  }
  for (const k of oldSet) {
    if (tails.has(k)) continue;
    changed++;
    const [poster, tailer] = k.split("|");
    writes.push(
      db
        .prepare("DELETE FROM board_tails WHERE poster = ? AND tailer = ? AND day = ?")
        .bind(poster, tailer, day),
    );
  }
  writes.push(
    db
      .prepare(
        `INSERT INTO board_days (day, refreshed_at) VALUES (?, ?)
         ON CONFLICT (day) DO UPDATE SET refreshed_at = excluded.refreshed_at`,
      )
      .bind(day, now),
  );
  if (changed > 0 || markSelf) {
    const keys = keysAt(dayStart).filter((k) => markSelf || !k.startsWith("day:"));
    writes.push(...markDirty(db, GLOBAL, keys, now));
  }
  await db.batch(writes);
  return changed;
}

/** Statements that mark boards (by period key) dirty. */
export function markDirty(
  db: D1Database,
  scope: string,
  periodKeys: Iterable<string>,
  now: number,
): D1PreparedStatement[] {
  return [...new Set(periodKeys)].map((key) =>
    db
      .prepare(
        `INSERT INTO board_meta (scope, period_key, dirty, dirty_since, marked_at)
         VALUES (?, ?, 1, ?3, ?3)
         ON CONFLICT (scope, period_key) DO UPDATE SET
           dirty = 1, dirty_since = COALESCE(board_meta.dirty_since, ?3), marked_at = ?3`,
      )
      .bind(scope, key, now),
  );
}

/** Period keys of every board a settle at `unixSec` touches. */
export const keysAt = (unixSec: number) => PERIOD_KINDS.map((k) => periodAt(k, unixSec).key);

/**
 * The first settled day in `[start, end)` (unix seconds) that isn't in board_daily yet, or null.
 * A week, month or all-time board waits until every settled day in it has been read.
 */
export async function missingDay(
  db: D1Database,
  start: number,
  end: number,
): Promise<number | null> {
  const row = await db
    .prepare(
      `SELECT d FROM (
         SELECT DISTINCT strftime('%Y-%m-%d', closed_at, 'unixepoch') AS d FROM rounds
         WHERE state = 1 AND closed_at >= ?1 AND closed_at < ?2)
       WHERE d NOT IN (SELECT day FROM board_days) ORDER BY d LIMIT 1`,
    )
    .bind(start, end)
    .first<{ d: string }>();
  return row ? Date.parse(`${row.d}T00:00:00Z`) / 1000 : null;
}

/**
 * Rebuild a scope's open boards (today, this week, this month, all time) for a member list.
 * For communities, tournaments and teams: `rebuildScope(db, "community:<id>", memberIds, now)`.
 * Reads board_daily, so the global job must have refreshed the days (it does, every tick).
 * Two D1 batches per board, each writing only the rows that changed.
 */
export async function rebuildScope(
  db: D1Database,
  scope: string,
  members: readonly string[],
  now: number,
): Promise<RebuildResult[]> {
  if (!SCOPE_RE.test(scope) || scope === GLOBAL) throw new Error(`not a member scope: ${scope}`);
  const out: RebuildResult[] = [];
  for (const kind of PERIOD_KINDS) {
    out.push(await rebuildBoard(db, scope, periodAt(kind, now), { members, now }));
  }
  return out;
}
