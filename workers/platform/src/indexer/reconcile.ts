// Owned by workstream: indexer. Compares D1 with the live accounts and repairs what the chain
// owns. Runs from the cron every 10 minutes and on demand (POST /internal/indexer/reconcile).
//
// - Rounds that are still open, or were flagged `needs_refresh` (a tx came without event
//   logs), are re-read from their Round account: state, result, pot, prices and times are
//   copied from the account, because the account is the source of truth.
// - Counts the indexer derives itself (tickets per round) and the pool carry are compared and
//   any drift is logged, so a missed transaction shows up instead of hiding.
// - The pool's next_round is compared with the rounds D1 knows, to spot missing rounds.
import { log } from "../lib/log";
import { chunks, deriveRounds } from "./apply";
import { decodeAccount, type Value } from "./idl-coder";
import type { Rpc } from "./rpc";

export interface Drift {
  kind: "pool_carry" | "round_tickets" | "round_state" | "round_missing_account" | "rounds_missing";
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

/**
 * `all` checks every round instead of only open or flagged ones (used by scripts/reindex.mjs
 * to prove a rebuild equals the chain).
 */
export async function reconcile(
  db: D1Database,
  rpc: Rpc,
  opts: { all?: boolean } = {},
): Promise<ReconcileReport> {
  const pools = await db
    .prepare(
      `SELECT p.address, p.carry, (SELECT MAX(round_id) FROM rounds r WHERE r.pool = p.address) AS max_round
       FROM pools p`,
    )
    .all<{ address: string; carry: number; max_round: number | null }>();
  const rounds = await db
    .prepare(
      opts.all
        ? "SELECT address, state, tickets FROM rounds"
        : `SELECT address, state, tickets FROM rounds WHERE state = 0 OR needs_refresh = 1
           ORDER BY round_id DESC LIMIT 200`,
    )
    .all<{ address: string; state: number; tickets: number }>();

  const addresses = [
    ...pools.results.map((p) => p.address),
    ...rounds.results.map((r) => r.address),
  ];
  const data = addresses.length ? await rpc.getMultipleAccounts(addresses) : [];
  const account = new Map(addresses.map((a, i) => [a, data[i] ?? null]));
  const report: ReconcileReport = {
    at: Math.floor(Date.now() / 1000),
    checkedPools: pools.results.length,
    checkedRounds: rounds.results.length,
    repairedRounds: 0,
    chain: { tickets: 0, settled: 0, void: 0 },
    drift: [],
  };

  for (const p of pools.results) {
    const raw = account.get(p.address);
    const a = raw ? (decodeAccount(raw)?.data as Rec | undefined) : undefined;
    if (!a) continue;
    const carry = Number(a.carry as bigint);
    if (carry !== p.carry) {
      report.drift.push({ kind: "pool_carry", address: p.address, d1: p.carry, chain: carry });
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

  const stmts: D1PreparedStatement[] = [];
  const touched: string[] = [];
  for (const r of rounds.results) {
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
    report.chain.tickets += a.tickets as number;
    if (a.state === 1) report.chain.settled++;
    if (a.state === 2) report.chain.void++;
    if (a.tickets !== r.tickets) {
      report.drift.push({
        kind: "round_tickets",
        address: r.address,
        d1: r.tickets,
        chain: a.tickets,
      });
    }
    if (a.state !== r.state) {
      report.drift.push({ kind: "round_state", address: r.address, d1: r.state, chain: a.state });
    }
    stmts.push(
      db
        .prepare(
          `UPDATE rounds SET state = ?, lock_ts = ?, end_ts = ?, has_result = ?,
             result_mask = CASE WHEN ? THEN ? ELSE result_mask END,
             pot = CASE WHEN ? THEN ? ELSE pot END,
             paid_score = CASE WHEN ? THEN ? ELSE paid_score END,
             winners = CASE WHEN ? THEN ? ELSE winners END,
             share = CASE WHEN ? THEN ? ELSE share END,
             needs_refresh = 0
           WHERE address = ?`,
        )
        .bind(
          a.state,
          Number(a.lock_ts as bigint),
          Number(a.end_ts as bigint),
          a.has_result ? 1 : 0,
          a.has_result ? 1 : 0,
          a.result_mask,
          a.state === 1 ? 1 : 0,
          Number(a.pot as bigint),
          a.state === 1 ? 1 : 0,
          a.paid_score,
          a.state === 1 ? 1 : 0,
          a.winners,
          a.state === 1 ? 1 : 0,
          Number(a.share as bigint),
          r.address,
        ),
    );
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
    touched.push(r.address);
  }
  for (const part of chunks(stmts, 50)) await db.batch(part);
  report.repairedRounds = touched.length;
  await deriveRounds(db, touched);

  await db
    .prepare(
      `INSERT INTO indexer_cursor (name, value, updated_at) VALUES ('reconcile', ?, ?)
       ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(JSON.stringify(report), report.at)
    .run();
  if (report.drift.length) log("warn", "indexer.drift", { drift: report.drift });
  return report;
}
