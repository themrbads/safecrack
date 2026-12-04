// The SQL behind the boards, in two steps:
//   1. DAY_SQL reads one settled UTC day of tickets into per-wallet rows (board_daily) and the
//      mirror-verified tails of that day (board_tails). This is the only query that touches
//      `tickets`, and it is bounded by one day.
//   2. PERIOD_SQL adds board_daily rows up for any period (day, week, month, all-time) and any
//      member list, so a week, month or all-time rebuild reads wallets x days, not tickets.
import { LEGS } from "@safecrack/shared";
import type { Period } from "./periods";
import { dayRange, previousPeriod } from "./periods";
import { MIN_CALLS, MIN_VAULT_OWNERS, MIN_VAULT_TICKETS, type WalletAgg } from "./ranking";

// score = 5 - popcount((picks XOR mask) & 31); SQLite has no XOR, so (a | b) - (a & b).
const XOR = "((t.picks | r.result_mask) - (t.picks & r.result_mask))";
export const SCORE_SQL = `(${LEGS} - ((${XOR} & 1) + ((${XOR} >> 1) & 1) + ((${XOR} >> 2) & 1) + ((${XOR} >> 3) & 1) + ((${XOR} >> 4) & 1)))`;

/** A vault counts for streaks when the wallet's best ticket in it got this many right. */
const STREAK_HIT = 3;

/**
 * Tickets that count for rank on one day (?1 start, ?2 end, unix seconds): a settled vault with
 * a result that held MIN_VAULT_TICKETS tickets from MIN_VAULT_OWNERS wallets (a vault one player
 * fills alone proves nothing), an owner and picks, and not a tail of a wallet the tailer is
 * flagged as linked to (open or confirmed flags).
 */
const DAY_TICKETS = `
okr AS (
  SELECT r.address, r.lock_ts, r.result_mask FROM rounds r
  WHERE r.state = 1 AND r.result_mask IS NOT NULL AND r.closed_at >= ?1 AND r.closed_at < ?2
    AND (SELECT COUNT(*) FROM tickets x WHERE x.round = r.address) >= ${MIN_VAULT_TICKETS}
    AND (SELECT COUNT(DISTINCT x.owner) FROM tickets x
         WHERE x.round = r.address AND x.owner IS NOT NULL) >= ${MIN_VAULT_OWNERS}),
tk AS (
  SELECT t.owner AS wallet, t.round AS round, t.poster AS poster, t.picks AS picks,
         t.entry_slot AS slot, r.lock_ts AS lock_ts, ${SCORE_SQL} AS score
  FROM okr r JOIN tickets t ON t.round = r.address
  WHERE t.owner IS NOT NULL AND t.picks IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM board_flags f
                    WHERE t.poster IS NOT NULL AND f.wallet = t.owner AND f.related = t.poster
                      AND f.status <> 'cleared'))`;

/** One row per wallet for the day: totals plus the day's hit-run shape (lead, trail, best). */
export const DAY_SQL = `
WITH ${DAY_TICKETS},
agg AS (
  SELECT wallet, COUNT(*) AS tickets, SUM(score) AS correct, SUM(score = ${LEGS}) AS perfect,
         MAX(slot) AS last_slot
  FROM tk GROUP BY wallet),
vr AS (
  SELECT wallet, round, MIN(lock_ts) AS lock_ts, MAX(score) >= ${STREAK_HIT} AS hit
  FROM tk GROUP BY wallet, round),
seq AS (
  SELECT wallet, hit,
         ROW_NUMBER() OVER (PARTITION BY wallet ORDER BY lock_ts, round) AS rn,
         COUNT(*) OVER (PARTITION BY wallet) AS tot,
         ROW_NUMBER() OVER (PARTITION BY wallet ORDER BY lock_ts, round)
       - ROW_NUMBER() OVER (PARTITION BY wallet, hit ORDER BY lock_ts, round) AS grp
  FROM vr),
isl AS (
  SELECT wallet, COUNT(*) AS len, MIN(rn) AS a, MAX(rn) AS b, MAX(tot) AS tot
  FROM seq WHERE hit GROUP BY wallet, grp),
st AS (
  SELECT wallet, MAX(len) AS best,
         MAX(CASE WHEN a = 1 THEN len ELSE 0 END) AS lead,
         MAX(CASE WHEN b = tot THEN len ELSE 0 END) AS trail
  FROM isl GROUP BY wallet)
SELECT a.wallet, a.tickets, a.correct, a.perfect, a.last_slot,
       (SELECT COUNT(*) FROM vr v WHERE v.wallet = a.wallet) AS vaults,
       COALESCE(st.best, 0) AS best, COALESCE(st.lead, 0) AS lead, COALESCE(st.trail, 0) AS trail
FROM agg a LEFT JOIN st ON st.wallet = a.wallet`;

/**
 * Tails of the day that count for the poster: the poster held the same picks in that vault and
 * entered no later than the tail (chain-v2's mirror rule).
 */
export const DAY_TAILS_SQL = `
WITH ${DAY_TICKETS}
SELECT DISTINCT c.poster AS poster, c.wallet AS tailer
FROM tk c
WHERE c.poster IS NOT NULL AND c.poster <> c.wallet
  AND EXISTS (SELECT 1 FROM tickets o
              WHERE o.round = c.round AND o.owner = c.poster AND o.picks = c.picks
                AND o.entry_slot <= c.slot)`;

export interface DayRow {
  wallet: string;
  tickets: number;
  correct: number;
  perfect: number;
  last_slot: number;
  vaults: number;
  lead: number;
  trail: number;
  best: number;
}

export interface TailRow {
  poster: string;
  tailer: string;
}

/** The two reads of one day (rows, then tails), for one db.batch. */
export function dayStatements(db: D1Database, dayStart: number): D1PreparedStatement[] {
  const end = dayStart + 86_400;
  return [db.prepare(DAY_SQL).bind(dayStart, end), db.prepare(DAY_TAILS_SQL).bind(dayStart, end)];
}

const MEMBERS = "(?5 IS NULL OR wallet IN (SELECT value FROM json_each(?5)))";

/**
 * ?1 first day, ?2 day after the last, ?3 and ?4 the previous period's days (an empty range for
 * all-time), ?5 members JSON or NULL, ?6 "new player" cut-off day: no counted ticket before it
 * (NULL = nobody is new).
 *
 * Streaks join each day's run shape: a day that is hits from start to end ("allhit") joins the
 * trail of the last day before it and the lead of the first day after it, so runs carry across
 * days. Wallets that skipped a vault don't break a run (only vaults a wallet played count).
 */
export const PERIOD_SQL = `
WITH cur AS (
  SELECT wallet, SUM(tickets) AS tickets, SUM(correct) AS correct, SUM(perfect) AS perfect,
         MAX(last_slot) AS last_slot
  FROM board_daily WHERE day >= ?1 AND day < ?2 AND ${MEMBERS} GROUP BY wallet),
prev AS (
  SELECT wallet, SUM(tickets) * ${LEGS} AS calls, SUM(correct) AS correct
  FROM board_daily WHERE day >= ?3 AND day < ?4 AND ${MEMBERS} GROUP BY wallet),
sd AS (
  SELECT wallet, day, vaults AS n, lead, trail, best, (lead = vaults) AS allhit,
         SUM(CASE WHEN lead = vaults THEN 0 ELSE 1 END)
           OVER (PARTITION BY wallet ORDER BY day) AS g
  FROM board_daily WHERE day >= ?1 AND day < ?2 AND ${MEMBERS}),
sg AS (
  SELECT wallet, g, MAX(best) AS mb,
         SUM(CASE WHEN allhit THEN n ELSE 0 END) AS mid,
         MAX(CASE WHEN allhit THEN 0 ELSE trail END) AS tr,
         MAX(CASE WHEN allhit THEN 0 ELSE lead END) AS ld
  FROM sd GROUP BY wallet, g),
sx AS (
  SELECT wallet, MAX(mb, tr + mid + COALESCE(LEAD(ld) OVER (PARTITION BY wallet ORDER BY g), 0)) AS run
  FROM sg),
st AS (SELECT wallet, MAX(run) AS streak FROM sx GROUP BY wallet),
tl AS (
  SELECT t.poster AS wallet, COUNT(DISTINCT t.tailer) AS tailed
  FROM board_tails t JOIN cur c ON c.wallet = t.tailer AND c.tickets * ${LEGS} >= ${MIN_CALLS}
  WHERE t.day >= ?1 AND t.day < ?2 GROUP BY t.poster)
SELECT c.wallet, c.tickets, c.correct, c.perfect, c.last_slot,
       COALESCE(st.streak, 0) AS streak,
       COALESCE(p.calls, 0) AS prev_calls, COALESCE(p.correct, 0) AS prev_correct,
       COALESCE(tl.tailed, 0) AS tailed,
       CASE WHEN ?6 IS NULL THEN 0
            ELSE NOT EXISTS (SELECT 1 FROM board_daily b WHERE b.wallet = c.wallet AND b.day < ?6)
       END AS is_new
FROM cur c
LEFT JOIN prev p ON p.wallet = c.wallet
LEFT JOIN st ON st.wallet = c.wallet
LEFT JOIN tl ON tl.wallet = c.wallet`;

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

export function periodStatement(
  db: D1Database,
  period: Period,
  members: readonly string[] | null,
): D1PreparedStatement {
  const { from, to } = dayRange(period);
  const prev = previousPeriod(period);
  const p = prev ? dayRange(prev) : { from: "0000-00-00", to: "0000-00-00" };
  return db
    .prepare(PERIOD_SQL)
    .bind(from, to, p.from, p.to, members ? JSON.stringify(members) : null, prev ? p.from : null);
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
  const { from, to } = dayRange(period);
  return db
    .prepare(
      `SELECT COALESCE(SUM(tickets), 0) AS tickets, COALESCE(SUM(correct), 0) AS correct,
              COALESCE(SUM(perfect), 0) AS perfect,
              COALESCE(MAX(last_slot), 0) AS last_slot
       FROM board_daily WHERE wallet = ? AND day >= ? AND day < ?`,
    )
    .bind(wallet, from, to);
}

export type { AggRow };
