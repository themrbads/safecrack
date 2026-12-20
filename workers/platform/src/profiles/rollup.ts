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
// Ticket scans checkpoint source rowids and carry unfinished vaults into subsequent ticks.
// A historical change starts a bounded, ordered ledger refold without publishing partial totals.
import {
  canAppend,
  dayKey,
  emptyTotals,
  FEED_ASSETS,
  foldFacts,
  legAsset,
  LEG_OFF,
  type MarketCondition,
  marketCondition,
  modeForPool,
  modeIndex,
  type ModeIndex,
  type PlayerTotals,
  ROUND_SETTLED,
  ROUND_VOID,
  scoredCalls,
  type TicketFact,
  ticketScore,
} from "@safecrack/shared";
import { chunks } from "../indexer/apply";
import { log } from "../lib/log";
import { buildSummary } from "./summary";

const CURSOR = "rollup";
/** Transactions read from the change feed per tick. */
export const FEED_PAGE = 50;
/** Wallets written per db.batch (brief: one batch per 50 players). */
export const WALLETS_PER_BATCH = 50;
/** Bound source rows and D1 round queries independently, including incomplete ticket rows. */
export const TICKET_PAGE = 32;
/** Vaults a step reads tickets for. Each costs one D1 query, so the cron passes fewer. */
export const ROUND_PAGE = 8;
/** A wallet can hold at most 32 tickets per vault (one account per five-bit pick mask). */
export const REFOLD_PAGE = 64;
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
  last_ticket_rowid: number;
  revision: number;
}

interface PoolRow {
  address: string;
  kind: number;
  legs: string;
  poster_cut_bps: number;
  mode?: string | null;
}

interface TicketRow {
  address: string;
  round: string;
  owner: string;
  picks: number;
  poster: string | null;
  payout_owner: number | null;
}

type SourceTicket = Omit<TicketRow, "owner" | "picks"> & {
  rowid: number;
  owner: string | null;
  picks: number | null;
  entry_sig: string | null;
};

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
  disabled_mask: number;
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
  queued: boolean;
}

export interface StepOptions {
  now: number;
  /** Also retry pending vaults and recent vaults with missing tickets. */
  catchUp?: boolean;
  pageSize?: number;
  ticketPage?: number;
  roundPage?: number;
  /** Asked before the refold (3 D1 calls). Return false when the tick has no room left. */
  canRefold?: () => boolean;
  walletsPerBatch?: number;
  /** Test hook: called before each batch is sent; throwing simulates a crash mid-run. */
  beforeBatch?: (index: number) => void | Promise<void>;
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
  disabledMask: r.disabled_mask,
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
  modes?: ModeIndex,
): TicketFact[] {
  const legs = JSON.parse(pool.legs) as { kind: number; a: number; b: number }[];
  const assets = legs.map((l) => legAsset(l, pool.kind));
  const disabledMask = legs.reduce(
    (mask, leg, index) => (leg.kind === LEG_OFF ? mask | (1 << index) : mask),
    0,
  );
  const mode = modeForPool(r.pool, modes);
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
      mode,
      lockTs,
      settledAt,
      void: isVoid,
      picks: t.picks,
      resultMask: isVoid ? null : r.result_mask,
      assets,
      disabledMask,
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
  "stats_refolds",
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
  const pageSize = Math.min(opts.pageSize ?? FEED_PAGE, FEED_PAGE);
  const roundPage = Math.min(opts.roundPage ?? ROUND_PAGE, ROUND_PAGE);
  const result: StepResult = {
    txs: 0,
    rounds: 0,
    facts: 0,
    wallets: 0,
    pending: 0,
    reset: false,
    queued: false,
  };

  // One call for the cursor and a check that the feed row it points at is still the same one.
  const saved = await db
    .prepare(`SELECT c.last_rowid, c.last_signature,
        (SELECT signature FROM indexed_txs WHERE rowid = c.last_rowid) AS at_signature
      FROM stats_cursor c WHERE c.name = ?`)
    .bind(CURSOR)
    .first<{ last_rowid: number; last_signature: string | null; at_signature: string | null }>();
  let cursor: Cursor = { rowid: saved?.last_rowid ?? 0, signature: saved?.last_signature ?? null };
  if (saved && cursor.rowid > 0 && saved.at_signature !== cursor.signature) {
    // The read model was rebuilt underneath us (rowids restart): rebuild stats too.
    log("warn", "stats.reset", { cursor: cursor.rowid });
    await resetStats(db);
    cursor = { rowid: 0, signature: null };
    result.reset = true;
  }

  // The change feed page and the durable queue (old vaults stay reachable after the feed
  // advances) share one call.
  const [feedPage, queuePage] = await db.batch<
    { id: number; signature: string; ok: number } & { round: string }
  >([
    db
      .prepare(
        "SELECT rowid AS id, signature, ok FROM indexed_txs WHERE rowid > ? ORDER BY rowid LIMIT ?",
      )
      .bind(cursor.rowid, pageSize),
    // Start from the queue, not from every settled round: CROSS JOIN fixes the order, `pending > 0`
    // lets the partial index apply, and `+r.state` keeps the lookup on the address.
    db
      .prepare(`SELECT s.round FROM stats_rounds s CROSS JOIN rounds r ON r.address = s.round
        WHERE s.pending = 2 AND s.pending > 0 AND +r.state IN (1, 2) ORDER BY s.updated_at, s.round LIMIT ?`)
      .bind(roundPage + 1),
  ]);
  const feed = feedPage?.results ?? [];
  const queued = queuePage?.results ?? [];
  result.txs = feed.length;
  const last = feed[feed.length - 1];
  const next: Cursor = last ? { rowid: last.id, signature: last.signature } : cursor;
  const sigs = feed.filter((t) => t.ok === 1).map((t) => t.signature);
  const roundIds = new Set(queued.slice(0, roundPage).map((row) => row.round));
  // Revisit early rows whose missing entry details arrived after the scan passed them.
  const revisit = new Map<string, number>();
  const touch = (round: string, rowid: number) => {
    roundIds.add(round);
    revisit.set(round, Math.min(revisit.get(round) ?? rowid, rowid));
  };
  // Which vaults those transactions touched, plus the catch-up lookups: one call.
  const lookups: D1PreparedStatement[] = [];
  const kinds: ("closed" | "entered" | "pending" | "short")[] = [];
  if (sigs.length) {
    const q = marks(sigs.length);
    lookups.push(
      db
        .prepare(`SELECT address AS round, 0 AS start FROM rounds WHERE closed_sig IN (${q})`)
        .bind(...sigs),
      db
        .prepare(`SELECT round, MIN(rowid) - 1 AS start FROM tickets
          WHERE entry_sig IN (${q}) GROUP BY round`)
        .bind(...sigs),
    );
    kinds.push("closed", "entered");
  }
  if (opts.catchUp) {
    lookups.push(
      // `pending > 0` lets the partial index apply; without it this reads the whole table.
      db.prepare(`SELECT round FROM stats_rounds
         WHERE pending = 1 AND pending > 0 ORDER BY updated_at, round LIMIT 20`),
      db
        .prepare(`SELECT r.address AS round FROM rounds r LEFT JOIN stats_rounds s ON s.round = r.address
         WHERE r.lock_ts > ? AND r.state IN (1, 2) AND COALESCE(s.pending, 0) = 0
           AND r.tickets > COALESCE(s.tickets, 0)
         ORDER BY r.lock_ts DESC LIMIT 20`)
        .bind(now - CATCH_UP_SECS),
    );
    kinds.push("pending", "short");
  }
  if (lookups.length) {
    const found = await db.batch<{ round: string; start?: number }>(lookups);
    for (const [i, kind] of kinds.entries()) {
      for (const r of found[i]?.results ?? []) {
        if (kind === "closed" || kind === "entered") touch(r.round, r.start ?? 0);
        else if (kind === "short") touch(r.round, 0);
        else roundIds.add(r.round);
      }
    }
  }

  // Round metadata with its pool and registry mode: one call, SQL parameters under the cap.
  const roundParts = chunks([...roundIds], 50);
  const pages = roundParts.length
    ? await db.batch<RoundRow & Partial<PoolRow> & { pool_address: string | null }>(
        roundParts.map((part) =>
          db
            .prepare(
              `SELECT r.address, r.pool, r.state, r.lock_ts, r.end_ts, r.closed_at, r.result_mask,
           r.paid_score, r.winners, r.share, r.tickets, COALESCE(s.last_ticket_rowid, 0) AS last_ticket_rowid,
           COALESCE(s.revision, 0) AS revision, p.address AS pool_address, p.kind, p.legs,
           p.poster_cut_bps, m.mode
         FROM rounds r LEFT JOIN stats_rounds s ON s.round = r.address
           LEFT JOIN pools p ON p.address = r.pool
           LEFT JOIN vault_modes m ON m.pool = r.pool
         WHERE r.address IN (${marks(part.length)}) AND r.state IN (1, 2)`,
            )
            .bind(...part),
        ),
      )
    : [];
  const rounds = pages.flatMap((page) => page.results);
  // Keep the oldest pending work ahead of newly discovered rounds regardless of SQL row order.
  const rank = new Map([...roundIds].map((id, index) => [id, index]));
  rounds.sort((a, b) => (rank.get(a.address) ?? 0) - (rank.get(b.address) ?? 0));
  const active = rounds.slice(0, roundPage);
  result.rounds = active.length;
  const pools = new Map<string, PoolRow>();
  for (const r of active) {
    if (r.pool_address && r.legs !== undefined)
      pools.set(r.pool, {
        address: r.pool_address,
        kind: r.kind as number,
        legs: r.legs,
        poster_cut_bps: r.poster_cut_bps as number,
        mode: r.mode,
      });
  }
  const modes = modeIndex(
    [...pools.values()].flatMap((pool) =>
      pool.mode ? [{ pool: pool.address, mode: pool.mode }] : [],
    ),
  );

  const roundScan = new Map<string, { rowid: number; pending: number; revision: number }>();
  for (const r of rounds) {
    const rewind = revisit.get(r.address);
    roundScan.set(r.address, {
      rowid: rewind === undefined ? r.last_ticket_rowid : Math.min(r.last_ticket_rowid, rewind),
      pending: 2,
      revision: r.revision,
    });
  }
  const ready = active.filter((r) => {
    if (!notReady(r, pools.get(r.pool))) return true;
    const scan = roundScan.get(r.address);
    if (scan) scan.pending = 1;
    return false;
  });
  // Tickets (with whether the ledger has them) and the open/end prices for every ready vault in
  // one call. tickets_by_round (round, implicit rowid) makes each a seek, including partially
  // indexed rows. A round's page is trimmed below to what is left of the ticket budget.
  const budget = Math.min(opts.ticketPage ?? TICKET_PAGE, TICKET_PAGE);
  const byRound = new Map<string, TicketRow[]>();
  const prices = new Map<string, PriceRow[]>();
  const counted = new Set<string>();
  if (ready.length && budget > 0) {
    const reads = await db.batch<SourceTicket & PriceRow & { counted: number | null }>([
      ...ready.map((r) =>
        db
          .prepare(`SELECT t.rowid, t.address, t.round, t.owner, t.picks, t.poster, t.payout_owner,
            t.entry_sig, EXISTS (SELECT 1 FROM stats_tickets s WHERE s.ticket = t.address) AS counted
            FROM tickets t WHERE t.round = ? AND t.rowid > ? ORDER BY t.rowid LIMIT ?`)
          .bind(r.address, (roundScan.get(r.address) as { rowid: number }).rowid, budget + 1),
      ),
      db
        .prepare(`SELECT round, phase, feed, price, expo FROM price_snapshots
          WHERE round IN (${marks(ready.length)}) AND phase IN (0, 1) AND feed IN (0, 1)`)
        .bind(...ready.map((r) => r.address)),
    ]);
    let remaining = budget;
    for (const [i, r] of ready.entries()) {
      const scan = roundScan.get(r.address);
      const results = reads[i]?.results ?? [];
      if (!scan) continue;
      const page = results.slice(0, remaining);
      // Past the budget the vault stays queued and is read again from where it stopped.
      scan.pending = results.length > page.length ? 2 : 0;
      scan.rowid = page.at(-1)?.rowid ?? scan.rowid;
      remaining -= page.length;
      byRound.set(
        r.address,
        page.filter((t): t is typeof t & TicketRow => {
          if (t.counted) counted.add(t.address);
          return t.entry_sig !== null && t.owner !== null && t.picks !== null;
        }),
      );
    }
    for (const p of reads[ready.length]?.results ?? []) {
      const group = prices.get(p.round) ?? [];
      group.push(p);
      prices.set(p.round, group);
    }
  }
  const priced = ready.filter((r) => byRound.get(r.address)?.some((t) => !counted.has(t.address)));
  const facts = priced.flatMap((r) =>
    roundFacts(
      r,
      pools.get(r.pool) as PoolRow,
      (byRound.get(r.address) ?? []).filter((t) => !counted.has(t.address)),
      prices.get(r.address) ?? [],
      modes,
    ),
  );
  result.facts = facts.length;
  result.pending = [...roundScan.values()].filter((p) => p.pending > 0).length;
  result.queued = queued.length > roundPage || [...roundScan.values()].some((p) => p.pending === 2);

  // Group by wallet and write, WALLETS_PER_BATCH wallets per batch.
  const byWallet = new Map<string, TicketFact[]>();
  for (const f of facts) byWallet.set(f.wallet, [...(byWallet.get(f.wallet) ?? []), f]);
  const wallets = [...byWallet.keys()].sort();
  result.wallets = wallets.length;
  const groups = wallets.length ? chunks(wallets, opts.walletsPerBatch ?? WALLETS_PER_BATCH) : [[]];
  for (const [gi, group] of groups.entries()) {
    const stmts = await walletStatements(db, group, byWallet, now);
    if (gi === groups.length - 1) {
      for (const [round, scan] of roundScan) {
        stmts.push(
          db
            .prepare(`INSERT INTO stats_guard (failed) SELECT 1
              WHERE COALESCE((SELECT revision FROM stats_rounds WHERE round = ?), 0) != ?`)
            .bind(round, scan.revision),
          db
            .prepare(`INSERT INTO stats_rounds (round, tickets, pending, updated_at, last_ticket_rowid, revision)
            VALUES (?, 0, ?, ?, ?, 1)
            ON CONFLICT(round) DO UPDATE SET pending = excluded.pending, updated_at = excluded.updated_at,
              last_ticket_rowid = excluded.last_ticket_rowid, revision = revision + 1`)
            .bind(round, scan.pending, now, scan.rowid),
        );
      }
      if (next.rowid !== cursor.rowid || result.reset) stmts.push(writeCursor(db, next, now));
    }
    if (!stmts.length) continue;
    await opts.beforeBatch?.(gi);
    await db.batch(stmts);
  }
  // A tick that counted tickets is already at its call budget: refolds wait for a quiet one.
  if (result.facts) result.queued = true;
  else if (opts.canRefold?.() ?? true) result.queued = (await refoldOne(db, now)) || result.queued;
  else result.queued = true;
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
  const q = marks(group.length);
  const states = await db.batch([
    db
      .prepare(`SELECT wallet, totals, version FROM player_stats WHERE wallet IN (${q})`)
      .bind(...group),
    db.prepare(`SELECT * FROM stats_refolds WHERE wallet IN (${q})`).bind(...group),
  ]);
  const existing = new Map(
    ((states[0]?.results ?? []) as { wallet: string; totals: string; version: number }[]).map(
      (r) => [r.wallet, { totals: JSON.parse(r.totals) as PlayerTotals, version: r.version }],
    ),
  );
  const refolds = new Map(((states[1]?.results ?? []) as RefoldRow[]).map((r) => [r.wallet, r]));
  const increments = new Map<string, number>();

  const stmts: D1PreparedStatement[] = [];
  for (const wallet of group) {
    const fresh = byWallet.get(wallet) ?? [];
    const prev = existing.get(wallet);
    const refold = refolds.get(wallet);
    const version = prev?.version ?? 0;
    stmts.push(walletGuard(db, wallet, version, refold?.version ?? 0));
    for (const f of fresh) {
      stmts.push(ledgerInsert(db, f, now));
      increments.set(f.round, (increments.get(f.round) ?? 0) + 1);
    }
    if (refold || (prev && !canAppend(prev.totals, fresh))) {
      const keep =
        refold?.last_lock != null &&
        fresh.every((f) =>
          afterVault(f.lockTs, f.round, refold.last_lock as number, refold.last_round as string),
        );
      stmts.push(
        refoldUpsert(db, wallet, keep && refold ? refold : null, (refold?.version ?? 0) + 1, now),
      );
    } else {
      stmts.push(
        statsUpsert(db, foldFacts(prev?.totals ?? emptyTotals(wallet), fresh), version + 1, now),
      );
    }
    const days = new Map<string, { tickets: number; calls: number; correct: number }>();
    for (const f of fresh) {
      if (f.void || f.resultMask === null) continue;
      const d = days.get(dayKey(f.settledAt)) ?? { tickets: 0, calls: 0, correct: 0 };
      d.tickets += 1;
      const calls = scoredCalls(f.picks, f.resultMask, f.disabledMask);
      d.calls += calls.length;
      d.correct += calls.filter((call) => call.correct).length;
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
  for (const [round, n] of increments) {
    stmts.push(
      db
        .prepare(`INSERT INTO stats_rounds (round, tickets, pending, updated_at)
       VALUES (?, ?, 2, ?) ON CONFLICT(round) DO UPDATE SET tickets = tickets + excluded.tickets`)
        .bind(round, n, now),
    );
  }
  return stmts;
}

interface RefoldRow {
  wallet: string;
  last_lock: number | null;
  last_round: string | null;
  totals: string | null;
  version: number;
  updated_at: number;
}

function afterVault(lock: number, round: string, lastLock: number, lastRound: string): boolean {
  return lock > lastLock || (lock === lastLock && round > lastRound);
}

const walletGuard = (db: D1Database, wallet: string, published: number, refold: number) =>
  db
    .prepare(`INSERT INTO stats_guard (failed) SELECT 1
    WHERE COALESCE((SELECT version FROM player_stats WHERE wallet = ?1), 0) != ?2
       OR COALESCE((SELECT version FROM stats_refolds WHERE wallet = ?1), 0) != ?3`)
    .bind(wallet, published, refold);

function refoldUpsert(
  db: D1Database,
  wallet: string,
  checkpoint: Pick<RefoldRow, "last_lock" | "last_round" | "totals"> | null,
  version: number,
  now: number,
) {
  return db
    .prepare(`INSERT INTO stats_refolds (wallet, last_lock, last_round, totals, version, updated_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(wallet) DO UPDATE SET last_lock = excluded.last_lock,
      last_round = excluded.last_round, totals = excluded.totals, version = excluded.version,
      updated_at = excluded.updated_at`)
    .bind(
      wallet,
      checkpoint?.last_lock ?? null,
      checkpoint?.last_round ?? null,
      checkpoint?.totals ?? null,
      version,
      now,
    );
}

/** Advance one wallet by a bounded number of ledger facts, keeping vaults whole for streaks. */
async function refoldOne(db: D1Database, now: number): Promise<boolean> {
  const { results: pending } = await db
    .prepare(`SELECT r.*, COALESCE(s.version, 0) AS published
    FROM stats_refolds r LEFT JOIN player_stats s ON s.wallet = r.wallet
    ORDER BY r.updated_at, r.wallet LIMIT 2`)
    .all<RefoldRow & { published: number }>();
  const work = pending[0];
  if (!work) return false;
  const fromStart = work.last_lock === null;
  const read = db.prepare(`SELECT * FROM stats_tickets WHERE wallet = ?
    ${fromStart ? "" : "AND (lock_ts, round) > (?, ?)"}
    ORDER BY lock_ts, round, ticket LIMIT ?`);
  const { results } = await (fromStart
    ? read.bind(work.wallet, REFOLD_PAGE + 1)
    : read.bind(work.wallet, work.last_lock, work.last_round, REFOLD_PAGE + 1)
  ).all<LedgerRow>();
  const more = results.length > REFOLD_PAGE;
  const tail = results.at(-1);
  // The last vault may cross the page boundary. The on-chain pick mask caps it at 32 tickets,
  // so a page of 65 valid rows always includes at least one earlier whole vault.
  const page =
    more && tail
      ? results.filter((f) => f.lock_ts !== tail.lock_ts || f.round !== tail.round)
      : results;
  if (more && !page.length)
    throw new Error("Stats ledger exceeds the per-wallet vault ticket limit");
  const totals = foldFacts(
    work.totals ? (JSON.parse(work.totals) as PlayerTotals) : emptyTotals(work.wallet),
    page.map(asFact),
  );
  const end = page.at(-1);
  const guard = walletGuard(db, work.wallet, work.published, work.version);
  if (more && end) {
    await db.batch([
      guard,
      refoldUpsert(
        db,
        work.wallet,
        {
          last_lock: end.lock_ts,
          last_round: end.round,
          totals: JSON.stringify(totals),
        },
        work.version + 1,
        Math.max(now, work.updated_at + 1),
      ),
    ]);
  } else {
    await db.batch([
      guard,
      statsUpsert(db, totals, work.published + 1, now),
      db.prepare("DELETE FROM stats_refolds WHERE wallet = ?").bind(work.wallet),
    ]);
  }
  return more || pending.length > 1;
}

/** Plain INSERT: a ticket counted twice fails the batch it is in. */
const ledgerInsert = (db: D1Database, f: TicketFact, now: number) =>
  db
    .prepare(
      `INSERT INTO stats_tickets (ticket, wallet, round, pool, mode, lock_ts, settled_at, void, picks,
         result_mask, assets, condition, payout, created_at, disabled_mask)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      f.disabledMask ?? 0,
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
    if (r.txs < FEED_PAGE && !r.queued) return { steps, done: true, facts };
  }
  return { steps: maxSteps, done: false, facts };
}
