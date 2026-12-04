// Rebuild one board (scope + period): aggregate, rank every metric, keep the top 200, and write
// only the rows that changed. The writes and the board_meta row go in one db.batch, which D1
// runs as one transaction: a failure anywhere keeps the previous board whole.
import { LEGS } from "@safecrack/shared";
import { aggregateStatement, type AggRow, toAgg } from "./aggregate";
import { type Period, periodAt, PERIOD_KINDS } from "./periods";
import { MIN_CALLS, METRICS, type Metric, type RankedRow, rankAll, TOP_N } from "./ranking";

export const GLOBAL = "global";
/** global | community:<id> | tournament:<id> | team:<id>. */
export const SCOPE_RE = /^(global|(community|tournament|team):[A-Za-z0-9_-]{1,64})$/;

const ROW_COLS = ["score", "rank", "calls", "correct", "tickets", "perfect", "streak"] as const;

interface StoredRow extends RankedRow {
  metric: Metric;
}

export interface RebuildResult {
  scope: string;
  periodKey: string;
  players: number;
  eligible: number;
  written: number;
  deleted: number;
}

const tableCache = new Map<string, { at: number; ok: boolean }>();
/** For tests: forget which tables exist. */
export const resetTableCache = () => tableCache.clear();

/** Does a table another workstream owns exist yet? Remembered per isolate for 5 minutes. */
export async function tableExists(db: D1Database, name: string, now: number): Promise<boolean> {
  const hit = tableCache.get(name);
  if (hit && now - hit.at < 300) return hit.ok;
  const row = await db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
    .bind(name)
    .first<{ ok: number }>();
  tableCache.set(name, { at: now, ok: !!row });
  return !!row;
}

/** Wallets that opted out of public boards (profiles-stats' `hide_from_boards`). */
export const HIDDEN_SQL = "SELECT wallet FROM profiles WHERE hide_from_boards = 1";

/**
 * Recompute a board. `members` restricts it to a member list (communities, tournaments and
 * teams call this with theirs); null means every wallet (the global board).
 */
export async function rebuildBoard(
  db: D1Database,
  scope: string,
  period: Period,
  opts: { members?: readonly string[] | null; now: number },
): Promise<RebuildResult> {
  const { now } = opts;
  const members = opts.members ?? null;
  const hasProfiles = await tableExists(db, "profiles", now);
  const reads = [
    aggregateStatement(db, period, members),
    db
      .prepare(
        `SELECT metric, wallet, ${ROW_COLS.join(", ")} FROM board_entries
         WHERE scope = ? AND period_key = ?`,
      )
      .bind(scope, period.key),
  ];
  if (hasProfiles) reads.push(db.prepare(HIDDEN_SQL));
  const [aggRes, oldRes, hiddenRes] = await db.batch(reads);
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
      if (prev && ROW_COLS.every((c) => prev[c] === row[c])) continue;
      writes.push(
        db
          .prepare(
            `INSERT INTO board_entries (scope, period_key, metric, wallet, ${ROW_COLS.join(", ")}, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (scope, period_key, metric, wallet) DO UPDATE SET
               score = excluded.score, rank = excluded.rank, calls = excluded.calls,
               correct = excluded.correct, tickets = excluded.tickets, perfect = excluded.perfect,
               streak = excluded.streak, updated_at = excluded.updated_at`,
          )
          .bind(scope, period.key, metric, row.wallet, ...ROW_COLS.map((c) => row[c]), now),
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

/** Statements that mark the global boards holding `times` (settle times) dirty. */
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

/** Period keys of every board a settle at `unixSec` changes. */
export const keysAt = (unixSec: number) => PERIOD_KINDS.map((k) => periodAt(k, unixSec).key);

/**
 * Rebuild a scope's open boards (today, this week, this month, all time) for a member list.
 * For communities, tournaments and teams: `rebuildScope(db, "community:<id>", memberIds, now)`.
 * Eight D1 calls; mind your own daily cap (each board writes only the rows that changed).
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
