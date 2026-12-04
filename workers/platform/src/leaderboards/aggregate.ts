// The SQL that turns the indexer's tickets into one row per wallet for a period. Run once per
// board rebuild (cron), never on a request. Reads = settled tickets in the period (plus the
// previous period for "improved"), through idx_rounds_state_closed and tickets_by_round.
import { LEGS } from "@safecrack/shared";
import type { Period } from "./periods";
import { previousPeriod } from "./periods";
import type { WalletAgg } from "./ranking";

// score = 5 - popcount((picks XOR mask) & 31); SQLite has no XOR, so (a | b) - (a & b).
const XOR = "((t.picks | r.result_mask) - (t.picks & r.result_mask))";
export const SCORE_SQL = `(${LEGS} - ((${XOR} & 1) + ((${XOR} >> 1) & 1) + ((${XOR} >> 2) & 1) + ((${XOR} >> 3) & 1) + ((${XOR} >> 4) & 1)))`;

/** A vault counts for streaks when the wallet's best ticket in it got this many right. */
const STREAK_HIT = 3;

/**
 * Tickets that count for rank: settled vault with a result, an owner and picks, inside
 * [?from, ?end), from a scope member (?members = JSON array, or NULL for everyone), and not a
 * tail of a wallet the tailer is flagged as linked to (open or confirmed flags).
 */
const RANKED_TICKETS = `
  SELECT t.owner AS wallet, t.round AS round, t.poster AS poster, t.picks AS picks,
         t.entry_slot AS slot, r.lock_ts AS lock_ts, r.closed_at AS at, ${SCORE_SQL} AS score
  FROM rounds r JOIN tickets t ON t.round = r.address
  WHERE r.state = 1 AND r.result_mask IS NOT NULL AND r.closed_at >= ?3 AND r.closed_at < ?2
    AND t.owner IS NOT NULL AND t.picks IS NOT NULL
    AND (?4 IS NULL OR t.owner IN (SELECT value FROM json_each(?4)))
    AND NOT EXISTS (SELECT 1 FROM board_flags f
                    WHERE t.poster IS NOT NULL AND f.wallet = t.owner AND f.related = t.poster
                      AND f.status <> 'cleared')`;

/**
 * ?1 period start, ?2 period end, ?3 previous period start (= ?1 for all-time), ?4 members or
 * NULL, ?5 "new player" cut-off: no ticket entered before it (NULL = nobody is new).
 */
export const AGGREGATE_SQL = `
WITH tk AS (${RANKED_TICKETS}),
cur AS (SELECT * FROM tk WHERE at >= ?1),
agg AS (
  SELECT wallet, COUNT(*) AS tickets, SUM(score) AS correct, SUM(score = ${LEGS}) AS perfect,
         MAX(slot) AS last_slot
  FROM cur GROUP BY wallet),
prev AS (
  SELECT wallet, COUNT(*) * ${LEGS} AS calls, SUM(score) AS correct
  FROM tk WHERE at < ?1 GROUP BY wallet),
vr AS (
  SELECT wallet, round, MIN(lock_ts) AS lock_ts, MAX(score) >= ${STREAK_HIT} AS hit
  FROM cur GROUP BY wallet, round),
seq AS (
  SELECT wallet, hit,
         ROW_NUMBER() OVER (PARTITION BY wallet ORDER BY lock_ts, round)
       - ROW_NUMBER() OVER (PARTITION BY wallet, hit ORDER BY lock_ts, round) AS grp
  FROM vr),
st AS (
  SELECT wallet, MAX(n) AS streak
  FROM (SELECT wallet, grp, COUNT(*) AS n FROM seq WHERE hit GROUP BY wallet, grp)
  GROUP BY wallet),
tl AS (
  SELECT c.poster AS wallet, COUNT(DISTINCT c.wallet) AS tailed
  FROM cur c
  WHERE c.poster IS NOT NULL AND c.poster <> c.wallet
    AND EXISTS (SELECT 1 FROM tickets o
                WHERE o.round = c.round AND o.owner = c.poster AND o.picks = c.picks
                  AND o.entry_slot <= c.slot)
  GROUP BY c.poster)
SELECT a.wallet, a.tickets, a.correct, a.perfect, a.last_slot,
       COALESCE(st.streak, 0) AS streak,
       COALESCE(p.calls, 0) AS prev_calls, COALESCE(p.correct, 0) AS prev_correct,
       COALESCE(tl.tailed, 0) AS tailed,
       CASE WHEN ?5 IS NULL THEN 0
            ELSE NOT EXISTS (SELECT 1 FROM tickets o WHERE o.owner = a.wallet AND o.entry_at < ?5)
       END AS is_new
FROM agg a
LEFT JOIN prev p ON p.wallet = a.wallet
LEFT JOIN st ON st.wallet = a.wallet
LEFT JOIN tl ON tl.wallet = a.wallet`;

interface AggRow {
  wallet: string;
  tickets: number;
  correct: number;
  perfect: number;
  last_slot: number | null;
  streak: number;
  prev_calls: number;
  prev_correct: number;
  tailed: number;
  is_new: number;
}

export function aggregateStatement(
  db: D1Database,
  period: Period,
  members: readonly string[] | null,
): D1PreparedStatement {
  const prev = previousPeriod(period);
  return db
    .prepare(AGGREGATE_SQL)
    .bind(
      period.start,
      period.end,
      prev ? prev.start : period.start,
      members ? JSON.stringify(members) : null,
      prev ? prev.start : null,
    );
}

export function toAgg(r: AggRow): WalletAgg {
  return {
    wallet: r.wallet,
    tickets: r.tickets,
    calls: r.tickets * LEGS,
    correct: r.correct,
    perfect: r.perfect,
    streak: r.streak,
    lastSlot: r.last_slot ?? 0,
    prevCalls: r.prev_calls,
    prevCorrect: r.prev_correct,
    isNew: r.is_new === 1,
    tailed: r.tailed,
  };
}

/** One wallet's own numbers in a period (for "my rank" below the stored top 200). */
export function walletStatement(
  db: D1Database,
  period: Period,
  wallet: string,
): D1PreparedStatement {
  return db
    .prepare(
      `SELECT COUNT(*) AS tickets, COALESCE(SUM(${SCORE_SQL}), 0) AS correct,
              COALESCE(SUM(${SCORE_SQL} = ${LEGS}), 0) AS perfect
       FROM tickets t JOIN rounds r ON r.address = t.round
       WHERE t.owner = ?1 AND t.picks IS NOT NULL AND r.state = 1 AND r.result_mask IS NOT NULL
         AND r.closed_at >= ?2 AND r.closed_at < ?3
         AND NOT EXISTS (SELECT 1 FROM board_flags f
                         WHERE t.poster IS NOT NULL AND f.wallet = t.owner
                           AND f.related = t.poster AND f.status <> 'cleared')`,
    )
    .bind(wallet, period.start, period.end);
}

export type { AggRow };
