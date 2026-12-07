// Owned by workstream: indexer. Compares D1 with the live accounts and repairs what the chain
// owns. Runs from the cron every 10 minutes (on its own tick, not with the sync step) and on
// demand (POST /internal/indexer/reconcile, /verify).
//
// - Rounds that are still open, or were flagged `needs_refresh` (a tx came without complete
//   event logs), are re-read from their Round account (finalized): state, result, pot, prices
//   and times are copied from the account, because the account is the source of truth.
// - Never backwards: a finalized read can be a few seconds older than what the live path
//   already applied, so a round is only written when the account is at the same or a later
//   state, and only when something differs (D1 bills every row an UPDATE matches).
// - Counts the indexer derives itself (tickets per round) and the pool carry are compared and
//   any drift is logged, so a missed transaction shows up instead of hiding.
// - The pool's next_round is compared with the rounds D1 knows, to spot missing rounds.
import { log } from "../lib/log";
import { chunks, deriveRounds, roundDerivationCalls } from "./apply";
import { decodeAccount, type Value } from "./idl-coder";
import type { Rpc } from "./rpc";

export interface Drift {
  kind:
    | "pool_carry"
    | "round_tickets"
    | "round_state"
    | "round_missing_account"
    | "rounds_missing"
    /** The account read is behind D1 (normal for a few seconds after a live update). */
    | "stale_account";
  address: string;
  d1: unknown;
  chain: unknown;
}

export interface ReconcileReport {
  at: number;
  checkedPools: number;
  checkedRounds: number;
  repairedRounds: number;
  /** Totals read from the accounts that were checked. */
  chain: { tickets: number; settled: number; void: number };
  drift: Drift[];
}

type Rec = Record<string, Value>;

interface RoundRow {
  address: string;
  pool: string;
  round_id: number | null;
  state: number;
  tickets: number;
  lock_ts: number | null;
  end_ts: number | null;
  has_result: number;
  result_mask: number | null;
  pot: number | null;
  paid_score: number | null;
  winners: number | null;
  share: number | null;
  closed_slot: number | null;
  needs_refresh: number;
}

const ROUND_COLS = `address, pool, round_id, state, tickets, lock_ts, end_ts, has_result,
  result_mask, pot, paid_score, winners, share, closed_slot, needs_refresh`;

async function selectIn<T>(db: D1Database, sql: string, keys: string[]): Promise<T[]> {
  const out: T[] = [];
  for (const part of chunks(keys)) {
    const q = part.map(() => "?").join(",");
    const rows = await db
      .prepare(sql.replace("(?)", `(${q})`))
      .bind(...part)
      .all<T>();
    out.push(...rows.results);
  }
  return out;
}

/**
 * `all` checks every round instead of only open or flagged ones; `addresses` checks only those
 * pools and rounds (scripts/reindex.mjs sends account data in chunks to /verify).
 */
export async function reconcile(
  db: D1Database,
  rpc: Rpc,
  opts: { all?: boolean; addresses?: string[]; ensureD1?: (calls: number) => void } = {},
): Promise<ReconcileReport> {
  const poolSql = `SELECT p.address, p.carry, p.carry_slot,
      (SELECT MAX(round_id) FROM rounds r WHERE r.pool = p.address) AS max_round FROM pools p`;
  type PoolRow = { address: string; carry: number; carry_slot: number; max_round: number | null };
  const pools = opts.addresses
    ? await selectIn<PoolRow>(db, `${poolSql} WHERE p.address IN (?)`, opts.addresses)
    : (await db.prepare(poolSql).all<PoolRow>()).results;
  const rounds = opts.addresses
    ? await selectIn<RoundRow>(
        db,
        `SELECT ${ROUND_COLS} FROM rounds WHERE address IN (?)`,
        opts.addresses,
      )
    : (
        await db
          .prepare(
            opts.all
              ? `SELECT ${ROUND_COLS} FROM rounds`
              : `SELECT ${ROUND_COLS} FROM rounds WHERE state = 0 OR needs_refresh = 1
                 ORDER BY round_id DESC LIMIT 200`,
          )
          .all<RoundRow>()
      ).results;

  const addresses = [...pools.map((p) => p.address), ...rounds.map((r) => r.address)];
  const read = addresses.length
    ? await rpc.getMultipleAccounts(addresses, "finalized")
    : { slot: null, values: [] };
  const account = new Map(addresses.map((a, i) => [a, read.values[i] ?? null]));
  const report: ReconcileReport = {
    at: Math.floor(Date.now() / 1000),
    checkedPools: pools.length,
    checkedRounds: rounds.length,
    repairedRounds: 0,
    chain: { tickets: 0, settled: 0, void: 0 },
    drift: [],
  };
  const stmts: D1PreparedStatement[] = [];

  for (const p of pools) {
    const raw = account.get(p.address);
    const a = raw ? (decodeAccount(raw)?.data as Rec | undefined) : undefined;
    if (!a) continue;
    const carry = Number(a.carry as bigint);
    if (carry !== p.carry) {
      report.drift.push({ kind: "pool_carry", address: p.address, d1: p.carry, chain: carry });
      // The account wins when it was read after the settle D1 took its carry from.
      if (read.slot !== null && read.slot > p.carry_slot) {
        stmts.push(
          db
            .prepare(
              "UPDATE pools SET carry = ?, carry_slot = ? WHERE address = ? AND carry_slot < ?",
            )
            .bind(carry, read.slot, p.address, read.slot),
        );
      }
    }
    // next_round - 1 is the last id opened (oracle pools may skip ids, so gaps below it
    // can't be counted; the newest one missing can).
    const lastOpened = Number(a.next_round as bigint) - 1;
    if (lastOpened >= 0 && (p.max_round ?? -1) < lastOpened) {
      report.drift.push({
        kind: "rounds_missing",
        address: p.address,
        d1: p.max_round,
        chain: lastOpened,
      });
    }
  }

  const repaired: string[] = [];
  const stateChanged: string[] = [];
  for (const r of rounds) {
    const raw = account.get(r.address);
    const a = raw ? (decodeAccount(raw)?.data as Rec | undefined) : undefined;
    if (!a) {
      report.drift.push({
        kind: "round_missing_account",
        address: r.address,
        d1: r.state,
        chain: null,
      });
      continue;
    }
    const state = a.state as number;
    report.chain.tickets += a.tickets as number;
    if (state === 1) report.chain.settled++;
    if (state === 2) report.chain.void++;
    if (state < r.state) {
      // The read is older than what D1 already applied. Never move a round backwards.
      report.drift.push({ kind: "stale_account", address: r.address, d1: r.state, chain: state });
      continue;
    }
    // Open rounds keep taking tickets, so only a D1 count below the account's is drift there.
    if (a.tickets !== r.tickets && (state !== 0 || r.tickets < (a.tickets as number))) {
      report.drift.push({
        kind: "round_tickets",
        address: r.address,
        d1: r.tickets,
        chain: a.tickets,
      });
    }
    if (state !== r.state) {
      report.drift.push({ kind: "round_state", address: r.address, d1: r.state, chain: state });
    }

    const settled = state === 1;
    const want = {
      round_id: Number(a.id as bigint),
      pool: a.pool as string,
      state,
      lock_ts: Number(a.lock_ts as bigint),
      end_ts: Number(a.end_ts as bigint),
      has_result: Math.max(r.has_result, a.has_result ? 1 : 0),
      result_mask: a.has_result ? (a.result_mask as number) : r.result_mask,
      pot: settled ? Number(a.pot as bigint) : r.pot,
      paid_score: settled ? (a.paid_score as number) : r.paid_score,
      winners: settled ? (a.winners as number) : r.winners,
      share: settled ? Number(a.share as bigint) : r.share,
      // Closed by a transaction D1 never saw: the read's slot is an upper bound for it.
      closed_slot: state !== 0 && r.closed_slot === null ? read.slot : r.closed_slot,
    };
    const differs =
      r.needs_refresh === 1 ||
      (Object.keys(want) as (keyof typeof want)[]).some((k) => want[k] !== r[k]);
    if (differs) {
      stmts.push(
        db
          .prepare(
            `UPDATE rounds SET round_id = ?, pool = ?, state = ?, lock_ts = ?, end_ts = ?,
               has_result = ?, result_mask = ?, pot = ?, paid_score = ?, winners = ?, share = ?,
               closed_slot = ?, needs_refresh = 0
             WHERE address = ? AND state <= ?`,
          )
          .bind(
            want.round_id,
            want.pool,
            want.state,
            want.lock_ts,
            want.end_ts,
            want.has_result,
            want.result_mask,
            want.pot,
            want.paid_score,
            want.winners,
            want.share,
            want.closed_slot,
            r.address,
            state,
          ),
      );
      repaired.push(r.address);
      if (state !== r.state) stateChanged.push(r.address);
    }
    if (state === 0 && !differs) continue; // prices only land with a write above or once closed
    for (const [phase, points] of [
      [0, a.start],
      [1, a.end],
    ] as [number, Rec[]][]) {
      points.forEach((pt, feed) => {
        if (!pt.publish_ts) return;
        stmts.push(
          db
            .prepare(
              `INSERT INTO price_snapshots (round, phase, feed, price, expo, publish_ts)
               VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(round, phase, feed) DO NOTHING`,
            )
            .bind(
              r.address,
              phase,
              feed,
              String(pt.price),
              pt.expo,
              Number(pt.publish_ts as bigint),
            ),
        );
      });
    }
  }
  const repairs = chunks(stmts, 50);
  // If the local ceiling is near, leave repairs untouched for the next reconcile tick.
  opts.ensureD1?.(repairs.length + roundDerivationCalls(0, stateChanged.length, 0) + 1);
  for (const part of repairs) await db.batch(part);
  report.repairedRounds = repaired.length;
  await deriveRounds(db, [], { rounds: stateChanged, tickets: [] });

  await db
    .prepare(
      `INSERT INTO indexer_cursor (name, value, updated_at) VALUES ('reconcile', ?, ?)
       ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(JSON.stringify(report), report.at)
    .run();
  const real = report.drift.filter((d) => d.kind !== "stale_account");
  if (real.length) log("warn", "indexer.drift", { drift: real });
  return report;
}
