// Owned by workstream: profiles-stats. The stats rollup: indexer read model -> player_stats,
// player_stats_daily. Runs from the cron job registry (src/jobs.ts) once a minute.
//
// Change feed: the indexer appends every transaction it applies to `indexed_txs` in the same
// batch as the rows it wrote, so rowid order is "order the read model changed", even during a
// backfill that walks backwards in time. Each tick reads the next page of rowids, finds the
// vaults those transactions settled, voided or added tickets to, and counts the tickets of those
// vaults that aren't in the `stats_tickets` ledger yet.
//
// Safe to run twice:
// - tickets already in the ledger are skipped before anything is computed;
// - every write for a group of wallets is one db.batch (one SQL transaction) that starts with a
//   plain INSERT into the ledger, so a concurrent run that counted the same ticket fails as a
//   whole, and a version guard aborts it if player_stats moved underneath it;
// - the cursor moves in the last batch of a page, so a run that dies half-way redoes that page
//   and skips what it already counted.
//
// Streaks need vault order. When a fact arrives for a vault at or before the last one counted
// (late tickets during a backfill), that wallet is recomputed from its ledger rows instead.
import {
  canAppend,
  dayKey,
  emptyTotals,
  FEED_ASSETS,
  foldFacts,
  legAsset,
  type MarketCondition,
  marketCondition,
  type PlayerTotals,
  ROUND_SETTLED,
  ROUND_VOID,
  type TicketFact,
  ticketScore,
} from "@safecrack/shared";
import { chunks } from "../indexer/apply";
import { log } from "../lib/log";
import { modeForPool } from "./mode";
import { buildSummary } from "./summary";

const CURSOR = "rollup";
/** Transactions read from the change feed per tick. */
export const FEED_PAGE = 50;
/** Wallets written per db.batch (brief: one batch per 50 players). */
export const WALLETS_PER_BATCH = 50;
/** Catch-up looks this far back for vaults whose ticket count doesn't match the ledger. */
export const CATCH_UP_SECS = 2 * 86_400;

const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

interface RoundRow {
  address: string;
  pool: string;
  state: number;
  lock_ts: number | null;
  end_ts: number | null;
  closed_at: number | null;
  result_mask: number | null;
  paid_score: number | null;
  winners: number | null;
  share: number | null;
  tickets: number;
}

interface PoolRow {
  address: string;
  kind: number;
  legs: string;
  poster_cut_bps: number;
}

interface TicketRow {
  address: string;
  round: string;
  owner: string;
  picks: number;
  poster: string | null;
  payout_owner: number | null;
}

interface LedgerRow {
  ticket: string;
  wallet: string;
  round: string;
  pool: string;
  mode: string;
  lock_ts: number;
  settled_at: number;
  void: number;
  picks: number;
  result_mask: number | null;
  assets: string;
  condition: string | null;
  payout: number;
}

export interface StepResult {
  txs: number;
  rounds: number;
  facts: number;
  wallets: number;
  pending: number;
  reset: boolean;
}

export interface StepOptions {
  now: number;
  /** Also retry pending vaults and recent vaults with missing tickets (every 10th tick). */
  catchUp?: boolean;
  pageSize?: number;
  walletsPerBatch?: number;
  /** Test hook: called before each batch is sent; throwing simulates a crash mid-run. */
  beforeBatch?: (index: number) => void;
}

// --------------------------------------------------------------------------------------------
// Facts

const asFact = (r: LedgerRow): TicketFact => ({
  ticket: r.ticket,
  wallet: r.wallet,
  round: r.round,
  pool: r.pool,
  mode: r.mode,
  lockTs: r.lock_ts,
  settledAt: r.settled_at,
  void: r.void === 1,
  picks: r.picks,
  resultMask: r.result_mask,
  assets: r.assets.split(",") as TicketFact["assets"],
  condition: r.condition as MarketCondition | null,
  payout: r.payout,
});

/** Price as a float in real units (price x 10^expo); only ratios of these are used. */
const realPrice = (price: string, expo: number) => Number(price) * 10 ** expo;

/** Why a closed vault can't be counted yet, or null when it can. */
function notReady(r: RoundRow, pool: PoolRow | undefined): string | null {
  if (!pool) return "pool not indexed";
  if (!r.lock_ts) return "lock time unknown";
  if (r.state === ROUND_SETTLED && r.result_mask === null) return "result unknown";
  return null;
}

type PriceRow = { round: string; phase: number; feed: number; price: string; expo: number };

/** Bucket a settled oracle vault by how far SOL and BTC moved (null without both prices). */
function conditionOf(prices: PriceRow[]): MarketCondition | null {
  const moves: Partial<Record<(typeof FEED_ASSETS)[number], number>> = {};
  FEED_ASSETS.forEach((asset, feed) => {
    const s = prices.find((p) => p.phase === 0 && p.feed === feed);
    const e = prices.find((p) => p.phase === 1 && p.feed === feed);
    if (!s || !e) return;
    const sp = realPrice(s.price, s.expo);
    if (sp > 0) moves[asset] = (Math.abs(realPrice(e.price, e.expo) - sp) / sp) * 10_000;
  });
  return marketCondition(moves);
}

/** Facts for one closed vault's (not yet counted) tickets. Pure. */
export function roundFacts(
  r: RoundRow,
  pool: PoolRow,
  tickets: TicketRow[],
  prices: PriceRow[],
): TicketFact[] {
  const legs = JSON.parse(pool.legs) as { kind: number; a: number; b: number }[];
  const assets = legs.map((l) => legAsset(l, pool.kind));
  const isVoid = r.state === ROUND_VOID;
  const condition = !isVoid && pool.kind === 0 ? conditionOf(prices) : null;
  const lockTs = r.lock_ts as number;
  const settledAt = r.closed_at ?? r.end_ts ?? lockTs;
  return tickets.map((t) => {
    // A refund (voided vault) gives the stake back; it isn't a win, so it counts as 0.
    let payout = isVoid ? 0 : (t.payout_owner ?? 0);
    if (
      t.payout_owner === null &&
      !isVoid &&
      (r.winners ?? 0) > 0 &&
      r.share !== null &&
      ticketScore(t.picks, r.result_mask as number) === r.paid_score
    ) {
      // Not claimed yet: the owner gets the share minus the poster's cut when tailing.
      payout = t.poster ? r.share - Math.floor((r.share * pool.poster_cut_bps) / 10_000) : r.share;
    }
    return {
      ticket: t.address,
      wallet: t.owner,
      round: r.address,
      pool: r.pool,
      mode: modeForPool(r.pool),
      lockTs,
      settledAt,
      void: isVoid,
      picks: t.picks,
      resultMask: isVoid ? null : r.result_mask,
      assets,
      condition,
      payout,
    };
  });
}

// --------------------------------------------------------------------------------------------
// Cursor

interface Cursor {
  rowid: number;
  signature: string | null;
}

async function readCursor(db: D1Database): Promise<Cursor> {
  const row = await db
    .prepare("SELECT last_rowid, last_signature FROM stats_cursor WHERE name = ?")
    .bind(CURSOR)
    .first<{ last_rowid: number; last_signature: string | null }>();
  return { rowid: row?.last_rowid ?? 0, signature: row?.last_signature ?? null };
}

const writeCursor = (db: D1Database, c: Cursor, now: number) =>
  db
    .prepare(
      `INSERT INTO stats_cursor (name, last_rowid, last_signature, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET last_rowid = excluded.last_rowid,
         last_signature = excluded.last_signature, updated_at = excluded.updated_at`,
    )
    .bind(CURSOR, c.rowid, c.signature, now);

/** Every derived stats table, emptied. The next ticks rebuild them from the read model. */
export const STATS_TABLES = [
  "stats_tickets",
  "stats_rounds",
  "player_stats",
  "player_stats_daily",
  "stats_cursor",
];

export async function resetStats(db: D1Database): Promise<void> {
  await db.batch(STATS_TABLES.map((t) => db.prepare(`DELETE FROM ${t}`)));
}

// --------------------------------------------------------------------------------------------
// One tick

export async function rollupStep(db: D1Database, opts: StepOptions): Promise<StepResult> {
  const { now } = opts;
  const pageSize = opts.pageSize ?? FEED_PAGE;
  const result: StepResult = { txs: 0, rounds: 0, facts: 0, wallets: 0, pending: 0, reset: false };

  let cursor = await readCursor(db);
  if (cursor.rowid > 0) {
    const at = await db
      .prepare("SELECT signature FROM indexed_txs WHERE rowid = ?")
      .bind(cursor.rowid)
      .first<{ signature: string }>();
    if (at?.signature !== cursor.signature) {
      // The read model was rebuilt underneath us (rowids restart): rebuild stats too.
      log("warn", "stats.reset", { cursor: cursor.rowid });
      await resetStats(db);
      cursor = { rowid: 0, signature: null };
      result.reset = true;
    }
  }

  const feed = (
    await db
      .prepare(
        "SELECT rowid AS id, signature, ok FROM indexed_txs WHERE rowid > ? ORDER BY rowid LIMIT ?",
      )
      .bind(cursor.rowid, pageSize)
      .all<{ id: number; signature: string; ok: number }>()
  ).results;
  result.txs = feed.length;
  const last = feed[feed.length - 1];
  const next: Cursor = last ? { rowid: last.id, signature: last.signature } : cursor;
  const sigs = feed.filter((t) => t.ok === 1).map((t) => t.signature);

  // Vaults touched by the new transactions (settled or voided by one, or a ticket entered).
  const roundIds = new Set<string>();
  for (const part of chunks(sigs, 50)) {
    const [closed, entered] = await db.batch<{ round: string }>([
      db
        .prepare(`SELECT address AS round FROM rounds WHERE closed_sig IN (${marks(part.length)})`)
        .bind(...part),
      db
        .prepare(`SELECT DISTINCT round FROM tickets WHERE entry_sig IN (${marks(part.length)})`)
        .bind(...part),
    ]);
    for (const r of [...(closed?.results ?? []), ...(entered?.results ?? [])])
      roundIds.add(r.round);
  }
  if (opts.catchUp) {
    const [pending, short] = await db.batch<{ round: string }>([
      db.prepare("SELECT round FROM stats_rounds WHERE pending = 1 LIMIT 20"),
      db
        .prepare(
          `SELECT r.address AS round FROM rounds r LEFT JOIN stats_rounds s ON s.round = r.address
           WHERE r.lock_ts > ? AND r.state IN (1, 2) AND r.tickets > COALESCE(s.tickets, 0)
           LIMIT 20`,
        )
        .bind(now - CATCH_UP_SECS),
    ]);
    for (const r of [...(pending?.results ?? []), ...(short?.results ?? [])]) roundIds.add(r.round);
  }

  // Load the closed ones with their pools.
  const rounds: RoundRow[] = [];
  for (const part of chunks([...roundIds], 50)) {
    const rows = await db
      .prepare(
        `SELECT address, pool, state, lock_ts, end_ts, closed_at, result_mask, paid_score, winners,
           share, tickets FROM rounds WHERE address IN (${marks(part.length)}) AND state IN (1, 2)`,
      )
      .bind(...part)
      .all<RoundRow>();
    rounds.push(...rows.results);
  }
  result.rounds = rounds.length;
  const poolIds = [...new Set(rounds.map((r) => r.pool))];
  const pools = new Map<string, PoolRow>();
  if (poolIds.length) {
    const rows = await db
      .prepare(
        `SELECT address, kind, legs, poster_cut_bps FROM pools WHERE address IN (${marks(poolIds.length)})`,
      )
      .bind(...poolIds)
      .all<PoolRow>();
    for (const p of rows.results) pools.set(p.address, p);
  }

  // Facts for tickets not counted yet: three queries for the whole page, not three per vault.
  const ready = rounds.filter((r) => !notReady(r, pools.get(r.pool)));
  const roundCounts = new Map<string, { tickets: number; pending: boolean }>();
  for (const r of rounds) roundCounts.set(r.address, { tickets: 0, pending: true });
  const tickets: TicketRow[] = [];
  const prices: PriceRow[] = [];
  for (const part of chunks(
    ready.map((r) => r.address),
    50,
  )) {
    const q = marks(part.length);
    const [t, p] = await db.batch([
      db
        .prepare(
          `SELECT address, round, owner, picks, poster, payout_owner FROM tickets
           WHERE round IN (${q}) AND entry_sig IS NOT NULL AND owner IS NOT NULL
             AND picks IS NOT NULL`,
        )
        .bind(...part),
      db
        .prepare(
          `SELECT round, phase, feed, price, expo FROM price_snapshots WHERE round IN (${q})`,
        )
        .bind(...part),
    ]);
    tickets.push(...((t?.results ?? []) as TicketRow[]));
    prices.push(...((p?.results ?? []) as PriceRow[]));
  }
  const counted = new Set<string>();
  for (const part of chunks(
    tickets.map((t) => t.address),
    50,
  )) {
    const rows = await db
      .prepare(`SELECT ticket FROM stats_tickets WHERE ticket IN (${marks(part.length)})`)
      .bind(...part)
      .all<{ ticket: string }>();
    for (const x of rows.results) counted.add(x.ticket);
  }
  const facts: TicketFact[] = [];
  for (const r of ready) {
    const mine = tickets.filter((t) => t.round === r.address);
    const fresh = roundFacts(
      r,
      pools.get(r.pool) as PoolRow,
      mine.filter((t) => !counted.has(t.address)),
      prices.filter((p) => p.round === r.address),
    );
    facts.push(...fresh);
    roundCounts.set(r.address, { tickets: mine.length, pending: false });
  }
  result.facts = facts.length;
  result.pending = [...roundCounts.values()].filter((c) => c.pending).length;

  // Group by wallet and write, WALLETS_PER_BATCH wallets per batch.
  const byWallet = new Map<string, TicketFact[]>();
  for (const f of facts) byWallet.set(f.wallet, [...(byWallet.get(f.wallet) ?? []), f]);
  const wallets = [...byWallet.keys()].sort();
  result.wallets = wallets.length;
  const groups = wallets.length ? chunks(wallets, opts.walletsPerBatch ?? WALLETS_PER_BATCH) : [[]];
  for (const [gi, group] of groups.entries()) {
    const stmts = await walletStatements(db, group, byWallet, now);
    if (gi === groups.length - 1) {
      for (const [round, c] of roundCounts) {
        stmts.push(
          db
            .prepare(
              `INSERT INTO stats_rounds (round, tickets, pending, updated_at) VALUES (?, ?, ?, ?)
               ON CONFLICT(round) DO UPDATE SET tickets = excluded.tickets,
                 pending = excluded.pending, updated_at = excluded.updated_at
               WHERE stats_rounds.tickets IS NOT excluded.tickets
                 OR stats_rounds.pending IS NOT excluded.pending`,
            )
            .bind(round, c.tickets, c.pending ? 1 : 0, now),
        );
      }
      if (next.rowid !== cursor.rowid || result.reset) stmts.push(writeCursor(db, next, now));
    }
    if (!stmts.length) continue;
    opts.beforeBatch?.(gi);
    await db.batch(stmts);
  }
  return result;
}

/** Ledger inserts, guarded player_stats writes and daily increments for a group of wallets. */
async function walletStatements(
  db: D1Database,
  group: string[],
  byWallet: Map<string, TicketFact[]>,
  now: number,
): Promise<D1PreparedStatement[]> {
  if (!group.length) return [];
  const existing = new Map<string, { totals: PlayerTotals; version: number }>();
  const rows = await db
    .prepare(
      `SELECT wallet, totals, version FROM player_stats WHERE wallet IN (${marks(group.length)})`,
    )
    .bind(...group)
    .all<{ wallet: string; totals: string; version: number }>();
  for (const r of rows.results) {
    existing.set(r.wallet, { totals: JSON.parse(r.totals) as PlayerTotals, version: r.version });
  }

  // Wallets whose new facts land before their last counted vault: recompute from the ledger.
  const redo = group.filter((w) => {
    const prev = existing.get(w);
    return prev && !canAppend(prev.totals, byWallet.get(w) ?? []);
  });
  const ledger = await ledgerFacts(db, redo);

  const stmts: D1PreparedStatement[] = [];
  for (const wallet of group) {
    const fresh = byWallet.get(wallet) ?? [];
    const prev = existing.get(wallet);
    const totals = !prev
      ? foldFacts(emptyTotals(wallet), fresh)
      : redo.includes(wallet)
        ? foldFacts(emptyTotals(wallet), [...(ledger.get(wallet) ?? []), ...fresh])
        : foldFacts(prev.totals, fresh);
    const version = prev?.version ?? 0;
    // Abort the whole batch if someone else wrote this wallet since we read it.
    stmts.push(
      db
        .prepare(
          `INSERT INTO stats_guard (failed) SELECT 1
           WHERE COALESCE((SELECT version FROM player_stats WHERE wallet = ?), 0) != ?`,
        )
        .bind(wallet, version),
    );
    for (const f of fresh) stmts.push(ledgerInsert(db, f, now));
    stmts.push(statsUpsert(db, totals, version + 1, now));
    const days = new Map<string, { tickets: number; calls: number; correct: number }>();
    for (const f of fresh) {
      if (f.void || f.resultMask === null) continue;
      const d = days.get(dayKey(f.settledAt)) ?? { tickets: 0, calls: 0, correct: 0 };
      d.tickets += 1;
      d.calls += f.assets.length;
      d.correct += ticketScore(f.picks, f.resultMask);
      days.set(dayKey(f.settledAt), d);
    }
    for (const [day, d] of days) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO player_stats_daily (wallet, day, tickets, calls, correct, created_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(wallet, day) DO UPDATE SET tickets = tickets + excluded.tickets,
               calls = calls + excluded.calls, correct = correct + excluded.correct`,
          )
          .bind(wallet, day, d.tickets, d.calls, d.correct, now),
      );
    }
  }
  return stmts;
}

/** Every counted fact of these wallets, from the ledger (one query per 50 wallets). */
async function ledgerFacts(db: D1Database, wallets: string[]): Promise<Map<string, TicketFact[]>> {
  const out = new Map<string, TicketFact[]>();
  for (const part of chunks(wallets, 50)) {
    const rows = await db
      .prepare(`SELECT * FROM stats_tickets WHERE wallet IN (${marks(part.length)})`)
      .bind(...part)
      .all<LedgerRow>();
    for (const r of rows.results) out.set(r.wallet, [...(out.get(r.wallet) ?? []), asFact(r)]);
  }
  return out;
}

/** Plain INSERT: a ticket counted twice fails the batch it is in. */
const ledgerInsert = (db: D1Database, f: TicketFact, now: number) =>
  db
    .prepare(
      `INSERT INTO stats_tickets (ticket, wallet, round, pool, mode, lock_ts, settled_at, void, picks,
         result_mask, assets, condition, payout, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      f.ticket,
      f.wallet,
      f.round,
      f.pool,
      f.mode,
      f.lockTs,
      f.settledAt,
      f.void ? 1 : 0,
      f.picks,
      f.resultMask,
      f.assets.join(","),
      f.condition,
      f.payout,
      now,
    );

function statsUpsert(db: D1Database, t: PlayerTotals, version: number, now: number) {
  const cols = {
    vaults: t.vaults,
    tickets: t.tickets,
    voided: t.voided,
    calls: t.calls.total,
    correct: t.calls.correct,
    perfect: t.perfect,
    sol_calls: t.byAsset.SOL.total,
    sol_correct: t.byAsset.SOL.correct,
    btc_calls: t.byAsset.BTC.total,
    btc_correct: t.byAsset.BTC.correct,
    yes_calls: t.yes.total,
    no_calls: t.no.total,
    current_streak: t.streak.current,
    best_streak: t.streak.best,
    best_round: t.bestRound?.round ?? null,
    best_score: t.bestRound?.score ?? null,
    payout: t.payout,
    first_played_at: t.firstPlayedAt,
    last_played_at: t.lastPlayedAt,
    totals: JSON.stringify(t),
    summary: JSON.stringify(buildSummary(t, now)),
    version,
    updated_at: now,
  };
  const names = Object.keys(cols);
  return db
    .prepare(
      `INSERT INTO player_stats (wallet, ${names.join(", ")}, created_at)
       VALUES (?, ${marks(names.length)}, ?)
       ON CONFLICT(wallet) DO UPDATE SET ${names.map((n) => `${n} = excluded.${n}`).join(", ")}`,
    )
    .bind(t.wallet, ...Object.values(cols), now);
}

/**
 * Rebuild every stats table from the read model: empty them, then run steps until the change
 * feed is drained (or `maxSteps` runs out; the cron carries on from the cursor).
 */
export async function rebuildStats(
  db: D1Database,
  now: number,
  maxSteps = 20,
): Promise<{ steps: number; done: boolean; facts: number }> {
  await resetStats(db);
  return drain(db, now, maxSteps);
}

/** Run steps until a step reads less than a full page, at most `maxSteps`. */
export async function drain(
  db: D1Database,
  now: number,
  maxSteps = 20,
): Promise<{ steps: number; done: boolean; facts: number }> {
  let facts = 0;
  for (let steps = 1; steps <= maxSteps; steps++) {
    const r = await rollupStep(db, { now, catchUp: true });
    facts += r.facts;
    if (r.txs < FEED_PAGE) return { steps, done: true, facts };
  }
  return { steps: maxSteps, done: false, facts };
}
