// Owned by workstream: indexer. Writes decoded transactions into the D1 read model.
//
// Idempotent and order-free by construction:
// - each instruction upserts only the columns it owns (enter owns entry columns, claim owns
//   claim columns, settle owns result columns), so two deliveries or a reversed order give the
//   same rows;
// - counts (tickets, stakes, pick_counts) and outcomes are recomputed from the rows at the end,
//   never incremented;
// - shared events go in with INSERT ... ON CONFLICT DO NOTHING RETURNING, and only rows that
//   were really inserted are handed to the queue and the VaultRoom.
// Events need context (a claim's round id comes from the round row). When a transaction
// arrives before its context (only during backfill or a badly reordered webhook), its event is
// skipped rather than guessed: events are never wrong, at worst missing. The tables converge.
import {
  chainEventId,
  type EventData,
  type EventType,
  LEGS,
  type SafecrackEvent,
} from "@safecrack/shared";
import type { DecodedTx, ProgramIx } from "./decode";
import type { Value } from "./idl-coder";

export type Source = "backfill" | "poll" | "webhook";
const DEFAULT_PUBKEY = "11111111111111111111111111111111";
const ROUND_SETTLED = 1;
const ROUND_VOID = 2;
const POOL_ORACLE = 0;
/** D1 allows 100 bound parameters per statement. */
const CHUNK = 90;

export interface ApplyResult {
  applied: number;
  skipped: number;
  newEvents: SafecrackEvent[];
  touchedRounds: string[];
  touchedPools: string[];
}

interface PoolInfo {
  kind: number;
  firstLockTs: number;
  roundSecs: number;
}
interface RoundInfo {
  pool: string;
  roundId: number;
  state: number;
  paidScore: number | null;
}

const num = (v: Value | undefined): number => Number(v as number | bigint);
const str = (v: Value | undefined): string => String(v);

export function chunks<T>(items: T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

export async function applyTransactions(
  db: D1Database,
  input: DecodedTx[],
  source: Source,
  opts: { force?: boolean } = {},
): Promise<ApplyResult> {
  const unique = [...new Map(input.map((t) => [t.signature, t])).values()].sort(
    (a, b) => a.slot - b.slot,
  );
  let txs = unique;
  if (!opts.force && unique.length) {
    const seen = new Set<string>();
    for (const part of chunks(unique.map((t) => t.signature))) {
      const rows = await db
        .prepare(`SELECT signature FROM indexed_txs WHERE signature IN (${marks(part.length)})`)
        .bind(...part)
        .all<{ signature: string }>();
      for (const r of rows.results) seen.add(r.signature);
    }
    txs = unique.filter((t) => !seen.has(t.signature));
  }
  const result: ApplyResult = {
    applied: txs.length,
    skipped: input.length - txs.length,
    newEvents: [],
    touchedRounds: [],
    touchedPools: [],
  };
  if (!txs.length) return result;

  const pools = await loadPools(db);
  const rounds = await loadRounds(db, txs);
  const writer = new BatchWriter(db);
  const touched = new Set<string>();
  const touchedPools = new Set<string>();

  for (const tx of txs) {
    writer.add(
      `INSERT INTO indexed_txs (signature, slot, block_time, ok, source) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(signature) DO NOTHING`,
      [tx.signature, tx.slot, tx.blockTime, tx.ok ? 1 : 0, source],
    );
    if (!tx.ok) continue;
    for (const ix of tx.ixs) {
      const ctx = { tx, ix, pools, rounds, writer, touched, touchedPools };
      HANDLERS[ix.name]?.(ctx);
    }
  }

  const results = await writer.run();
  result.newEvents = writer.newEvents(results);
  result.touchedRounds = [...touched];
  result.touchedPools = [...touchedPools];
  await deriveRounds(db, result.touchedRounds);
  await derivePools(db, result.touchedPools);
  return result;
}

class BatchWriter {
  private stmts: D1PreparedStatement[] = [];
  private events: { at: number; event: SafecrackEvent }[] = [];
  constructor(private db: D1Database) {}

  add(sql: string, params: unknown[]) {
    this.stmts.push(this.db.prepare(sql).bind(...params));
  }

  event(event: SafecrackEvent, meta: { signature?: string; ixIndex?: number; slot?: number }) {
    const data = event.data as { pool?: string; round?: string };
    this.events.push({ at: this.stmts.length, event });
    this.add(
      `INSERT INTO chain_events (id, type, signature, ix_index, slot, occurred_at, pool, round, envelope)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING RETURNING id`,
      [
        event.id,
        event.type,
        meta.signature ?? null,
        meta.ixIndex ?? null,
        meta.slot ?? null,
        event.occurredAt,
        data.pool ?? null,
        data.round ?? null,
        JSON.stringify(event),
      ],
    );
  }

  async run(): Promise<D1Result[]> {
    // One D1 batch = one SQL transaction: all of it lands, or none of it does.
    return this.stmts.length ? this.db.batch(this.stmts) : [];
  }

  newEvents(results: D1Result[]): SafecrackEvent[] {
    return this.events.filter((e) => (results[e.at]?.results?.length ?? 0) > 0).map((e) => e.event);
  }
}

interface Ctx {
  tx: DecodedTx;
  ix: ProgramIx;
  pools: Map<string, PoolInfo>;
  rounds: Map<string, RoundInfo>;
  writer: BatchWriter;
  touched: Set<string>;
  touchedPools: Set<string>;
}

function envelope<T extends EventType>(
  ctx: Ctx,
  type: T,
  data: EventData<T> & { round?: string },
): void {
  const { tx, ix } = ctx;
  const occurredAt = new Date((tx.blockTime ?? Math.floor(Date.now() / 1000)) * 1000).toISOString();
  const event = {
    id: chainEventId(tx.signature, ix.ixIndex, type),
    type,
    version: 1,
    occurredAt,
    source: "chain",
    data,
  } as SafecrackEvent;
  ctx.writer.event(event, { signature: tx.signature, ixIndex: ix.ixIndex, slot: tx.slot });
}

function eventOf(ix: ProgramIx, name: string) {
  return ix.events.filter((e) => e.name === name);
}

const HANDLERS: Record<string, (ctx: Ctx) => void> = {
  create_pool(ctx) {
    const { tx, ix, writer } = ctx;
    const a = ix.args.args as Record<string, Value>;
    const pool = ix.accounts.pool as string;
    const legs = (a.legs as Record<string, Value>[]).map((l) => ({
      kind: l.kind,
      a: l.a,
      b: l.b,
      bps: l.bps,
      label: new TextDecoder().decode(new Uint8Array(l.label as number[])).replace(/\0+$/, ""),
    }));
    const info = {
      kind: num(a.kind),
      firstLockTs: num(a.first_lock_ts),
      roundSecs: num(a.round_secs),
    };
    ctx.pools.set(pool, info);
    ctx.touchedPools.add(pool);
    writer.add(
      `INSERT INTO pools (address, pool_id, creator, kind, mint, vault, stake, poster_cut_bps,
         round_secs, price_window_secs, valve_rounds, n_feeds, resolver, first_lock_ts, legs,
         created_sig, created_slot, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(address) DO NOTHING`,
      [
        pool,
        num(a.pool_id),
        ix.accounts.creator,
        info.kind,
        ix.accounts.mint,
        ix.accounts.vault,
        num(a.stake),
        num(a.poster_cut_bps),
        info.roundSecs,
        num(a.price_window_secs),
        num(a.valve_rounds),
        num(a.n_feeds),
        str(a.resolver),
        info.firstLockTs,
        JSON.stringify(legs),
        tx.signature,
        tx.slot,
        tx.blockTime,
      ],
    );
    if (info.kind === POOL_ORACLE) {
      // Rounds seen before their pool (backfill walks backwards) get their real times now.
      writer.add(
        `UPDATE rounds SET lock_ts = ? + round_id * ?, end_ts = ? + (round_id + 1) * ? WHERE pool = ?`,
        [info.firstLockTs, info.roundSecs, info.firstLockTs, info.roundSecs, pool],
      );
    }
    envelope(ctx, "VaultCreated", {
      pool,
      creator: ix.accounts.creator as string,
      poolId: num(a.pool_id),
    });
  },

  open_round(ctx) {
    const { tx, ix, writer } = ctx;
    const pool = ix.accounts.pool as string;
    const round = ix.accounts.round as string;
    const roundId = num(ix.args.round_id);
    const info = ctx.pools.get(pool);
    // Oracle pools ignore the args: lock = first_lock_ts + id * round_secs (see open_round).
    const [lockTs, endTs] =
      info && info.kind === POOL_ORACLE
        ? [
            info.firstLockTs + roundId * info.roundSecs,
            info.firstLockTs + (roundId + 1) * info.roundSecs,
          ]
        : [num(ix.args.lock_ts), num(ix.args.end_ts)];
    const known = ctx.rounds.get(round);
    ctx.rounds.set(round, {
      pool,
      roundId,
      state: known?.state ?? 0,
      paidScore: known?.paidScore ?? null,
    });
    ctx.touched.add(round);
    writer.add(
      `INSERT INTO rounds (address, pool, round_id, lock_ts, end_ts, opened_sig, opened_slot, opened_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(address) DO UPDATE SET lock_ts = excluded.lock_ts, end_ts = excluded.end_ts,
         opened_sig = excluded.opened_sig, opened_slot = excluded.opened_slot,
         opened_at = excluded.opened_at`,
      [round, pool, roundId, lockTs, endTs, tx.signature, tx.slot, tx.blockTime],
    );
    // Without the pool we can't tell which times are real, and events must never be wrong.
    if (!info) return;
    envelope(ctx, "VaultOpened", { pool, roundId: String(roundId), lockTs, endTs, round });
  },

  enter(ctx) {
    const { tx, ix, writer } = ctx;
    const ticket = ix.accounts.ticket as string;
    const round = ix.accounts.round as string;
    const pool = ix.accounts.pool as string;
    const owner = ix.accounts.owner as string;
    const picks = num(ix.args.picks);
    const posterArg = str(ix.args.poster);
    const poster = posterArg !== DEFAULT_PUBKEY && posterArg !== owner ? posterArg : null;
    ctx.touched.add(round);
    writer.add(
      `INSERT INTO tickets (address, round, pool, owner, picks, poster, payer, entry_sig, entry_slot, entry_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(address) DO UPDATE SET round = excluded.round, pool = excluded.pool,
         owner = excluded.owner, picks = excluded.picks, poster = excluded.poster,
         payer = excluded.payer, entry_sig = excluded.entry_sig,
         entry_slot = excluded.entry_slot, entry_at = excluded.entry_at`,
      [
        ticket,
        round,
        pool,
        owner,
        picks,
        poster,
        ix.accounts.payer,
        tx.signature,
        tx.slot,
        tx.blockTime,
      ],
    );
    const ev = eventOf(ix, "TicketEntered")[0];
    const roundId = ev ? str(ev.data.round_id) : ctx.rounds.get(round)?.roundId?.toString();
    if (roundId === undefined) return;
    envelope(ctx, "TicketConfirmed", {
      pool,
      roundId,
      ticket,
      owner,
      picks,
      ...(poster ? { poster } : {}),
      round,
    });
  },

  record_price(ctx) {
    const { tx, ix, writer } = ctx;
    const round = ix.accounts.round as string;
    const pool = ix.accounts.pool as string;
    const phase = num(ix.args.phase);
    const recorded = eventOf(ix, "PriceRecorded");
    if (!recorded.length) {
      // Price values only live in the log or the account: let reconcile read the account.
      writer.add(`UPDATE rounds SET needs_refresh = 1 WHERE address = ?`, [round]);
      return;
    }
    for (const e of recorded) {
      writer.add(
        `INSERT INTO price_snapshots (round, phase, feed, price, expo, publish_ts, signature, slot)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(round, phase, feed) DO NOTHING`,
        [
          round,
          phase,
          num(e.data.feed),
          str(e.data.price),
          num(e.data.expo),
          num(e.data.publish_ts),
          tx.signature,
          tx.slot,
        ],
      );
    }
    const roundId = ctx.rounds.get(round)?.roundId;
    if (roundId === undefined) return;
    envelope(ctx, "PriceSnapshotRecorded", {
      pool,
      roundId: String(roundId),
      phase: phase === 0 ? "start" : "end",
      prices: recorded.map((e) => ({
        price: str(e.data.price),
        expo: num(e.data.expo),
        publishTs: num(e.data.publish_ts),
      })),
      round,
    });
  },

  resolve_manual(ctx) {
    const { ix, writer } = ctx;
    writer.add(`UPDATE rounds SET has_result = 1, result_mask = ? WHERE address = ?`, [
      num(ix.args.mask),
      ix.accounts.round,
    ]);
  },

  settle(ctx) {
    const { tx, ix, writer } = ctx;
    const round = ix.accounts.round as string;
    const pool = ix.accounts.pool as string;
    ctx.touched.add(round);
    const ev = eventOf(ix, "RoundSettled")[0];
    if (!ev) {
      writer.add(
        `UPDATE rounds SET state = 1, needs_refresh = 1, closed_sig = ?, closed_slot = ?, closed_at = ?
         WHERE address = ?`,
        [tx.signature, tx.slot, tx.blockTime, round],
      );
      const known = ctx.rounds.get(round);
      if (known) known.state = ROUND_SETTLED;
      return;
    }
    const d = ev.data;
    const roundId = num(d.round_id);
    const paidScore = num(d.paid_score);
    ctx.rounds.set(round, { pool, roundId, state: ROUND_SETTLED, paidScore });
    writer.add(
      `INSERT INTO rounds (address, pool, round_id, state, has_result, result_mask, pot, paid_score,
         winners, share, carry_after, closed_sig, closed_slot, closed_at)
       VALUES (?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(address) DO UPDATE SET state = 1, has_result = 1,
         result_mask = excluded.result_mask, pot = excluded.pot, paid_score = excluded.paid_score,
         winners = excluded.winners, share = excluded.share, carry_after = excluded.carry_after,
         closed_sig = excluded.closed_sig, closed_slot = excluded.closed_slot,
         closed_at = excluded.closed_at`,
      [
        round,
        pool,
        roundId,
        num(d.result_mask),
        num(d.pot),
        paidScore,
        num(d.winners),
        num(d.share),
        num(d.carry),
        tx.signature,
        tx.slot,
        tx.blockTime,
      ],
    );
    ctx.touchedPools.add(pool);
    envelope(ctx, "VaultSettled", {
      pool,
      roundId: String(roundId),
      resultMask: num(d.result_mask),
      paidScore,
      winners: num(d.winners),
      share: str(d.share),
      pot: str(d.pot),
      round,
    });
    envelope(ctx, "PrizePoolUpdated", { pool, carry: str(d.carry) });
  },

  void_round(ctx) {
    const { tx, ix, writer } = ctx;
    const round = ix.accounts.round as string;
    const pool = ix.accounts.pool as string;
    ctx.touched.add(round);
    const ev = eventOf(ix, "RoundVoided")[0];
    const known = ctx.rounds.get(round);
    const roundId = ev ? num(ev.data.round_id) : known?.roundId;
    if (roundId === undefined) {
      writer.add(
        `UPDATE rounds SET state = 2, closed_sig = ?, closed_slot = ?, closed_at = ? WHERE address = ?`,
        [tx.signature, tx.slot, tx.blockTime, round],
      );
      return;
    }
    ctx.rounds.set(round, {
      pool,
      roundId,
      state: ROUND_VOID,
      paidScore: known?.paidScore ?? null,
    });
    writer.add(
      `INSERT INTO rounds (address, pool, round_id, state, closed_sig, closed_slot, closed_at)
       VALUES (?, ?, ?, 2, ?, ?, ?)
       ON CONFLICT(address) DO UPDATE SET state = 2, closed_sig = excluded.closed_sig,
         closed_slot = excluded.closed_slot, closed_at = excluded.closed_at`,
      [round, pool, roundId, tx.signature, tx.slot, tx.blockTime],
    );
    envelope(ctx, "VaultVoided", { pool, roundId: String(roundId), round });
  },

  claim(ctx) {
    const { tx, ix, writer } = ctx;
    const round = ix.accounts.round as string;
    const pool = ix.accounts.pool as string;
    const ticket = ix.accounts.ticket as string;
    const ev = eventOf(ix, "Claimed")[0];
    // Without the event, the payout is the token balance change of the receiving accounts.
    const delta = (acct: string | undefined) => (acct ? Number(tx.tokenDeltas.get(acct) ?? 0n) : 0);
    const toOwner = ev ? num(ev.data.to_owner) : delta(ix.accounts.owner_token);
    const toPoster = ev ? num(ev.data.to_poster) : delta(ix.accounts.poster_token);
    const owner = ev ? str(ev.data.owner) : null;
    ctx.touched.add(round);
    writer.add(
      `INSERT INTO tickets (address, round, pool, owner, claim_sig, claim_slot, claimed_at, payout_owner, payout_poster)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(address) DO UPDATE SET claim_sig = excluded.claim_sig,
         claim_slot = excluded.claim_slot, claimed_at = excluded.claimed_at,
         payout_owner = excluded.payout_owner, payout_poster = excluded.payout_poster,
         owner = COALESCE(tickets.owner, excluded.owner)`,
      [ticket, round, pool, owner, tx.signature, tx.slot, tx.blockTime, toOwner, toPoster],
    );
    const known = ctx.rounds.get(round);
    if (!known || !owner) return;
    const roundId = String(known.roundId);
    envelope(ctx, "PrizeClaimed", { pool, roundId, ticket, owner, amount: String(toOwner), round });
    if (known.state === ROUND_SETTLED && toOwner + toPoster > 0) {
      envelope(ctx, "WinnerIdentified", {
        pool,
        roundId,
        ticket,
        owner,
        score: known.paidScore ?? LEGS,
        round,
      });
    }
  },
};

async function loadPools(db: D1Database): Promise<Map<string, PoolInfo>> {
  const rows = await db
    .prepare("SELECT address, kind, first_lock_ts, round_secs FROM pools")
    .all<{ address: string; kind: number; first_lock_ts: number; round_secs: number }>();
  return new Map(
    rows.results.map((r) => [
      r.address,
      { kind: r.kind, firstLockTs: r.first_lock_ts, roundSecs: r.round_secs },
    ]),
  );
}

async function loadRounds(db: D1Database, txs: DecodedTx[]): Promise<Map<string, RoundInfo>> {
  const addrs = [
    ...new Set(txs.flatMap((t) => t.ixs.map((ix) => ix.accounts.round).filter(Boolean))),
  ] as string[];
  const out = new Map<string, RoundInfo>();
  for (const part of chunks(addrs)) {
    const rows = await db
      .prepare(
        `SELECT address, pool, round_id, state, paid_score FROM rounds WHERE address IN (${marks(part.length)})`,
      )
      .bind(...part)
      .all<{
        address: string;
        pool: string;
        round_id: number;
        state: number;
        paid_score: number | null;
      }>();
    for (const r of rows.results) {
      out.set(r.address, {
        pool: r.pool,
        roundId: r.round_id,
        state: r.state,
        paidScore: r.paid_score,
      });
    }
  }
  return out;
}

// score = 5 - popcount((picks XOR mask) & 31); SQLite has no XOR, so (a | b) - (a & b).
const XOR = "((t.picks | r.result_mask) - (t.picks & r.result_mask))";
const SCORE = `(${LEGS} - ((${XOR} & 1) + ((${XOR} >> 1) & 1) + ((${XOR} >> 2) & 1) + ((${XOR} >> 3) & 1) + ((${XOR} >> 4) & 1)))`;

/** Pool carry = carry left by its latest settled round; round stakes need the pool's stake. */
export async function derivePools(db: D1Database, pools: string[]): Promise<void> {
  for (const part of chunks(pools)) {
    const latest = `FROM rounds r WHERE r.pool = pools.address AND r.state = 1
      AND r.carry_after IS NOT NULL ORDER BY r.closed_slot DESC LIMIT 1`;
    await db.batch([
      db
        .prepare(
          `UPDATE pools SET carry = COALESCE((SELECT r.carry_after ${latest}), 0),
             carry_slot = COALESCE((SELECT r.closed_slot ${latest}), 0)
           WHERE address IN (${marks(part.length)})`,
        )
        .bind(...part),
      db
        .prepare(
          `UPDATE rounds SET stakes = tickets * COALESCE((SELECT stake FROM pools WHERE pools.address = rounds.pool), 0)
           WHERE pool IN (${marks(part.length)})`,
        )
        .bind(...part),
    ]);
  }
}

/** Recompute everything that is derived from other rows, for the given rounds. */
export async function deriveRounds(db: D1Database, rounds: string[]): Promise<void> {
  for (const part of chunks(rounds)) {
    const counts = await db
      .prepare(
        `SELECT round, picks, COUNT(*) AS n FROM tickets
         WHERE entry_sig IS NOT NULL AND round IN (${marks(part.length)}) GROUP BY round, picks`,
      )
      .bind(...part)
      .all<{ round: string; picks: number; n: number }>();
    const byRound = new Map(part.map((r) => [r, new Array<number>(32).fill(0)]));
    for (const c of counts.results) {
      const arr = byRound.get(c.round);
      if (arr && c.picks >= 0 && c.picks < 32) arr[c.picks] = c.n;
    }
    const stmts = part.map((r) => {
      const pc = byRound.get(r) as number[];
      const total = pc.reduce((s, n) => s + n, 0);
      return db
        .prepare(
          `UPDATE rounds SET tickets = ?, pick_counts = ?,
             stakes = ? * COALESCE((SELECT stake FROM pools WHERE pools.address = rounds.pool), 0)
           WHERE address = ?`,
        )
        .bind(total, JSON.stringify(pc), total, r);
    });
    stmts.push(
      db
        .prepare(
          `UPDATE tickets AS t SET outcome = (
             SELECT CASE
               WHEN r.state = 2 THEN 'refunded'
               WHEN r.state = 1 AND COALESCE(t.payout_owner, 0) + COALESCE(t.payout_poster, 0) > 0 THEN 'won'
               WHEN r.state = 1 AND t.picks IS NOT NULL AND r.winners > 0 AND ${SCORE} = r.paid_score THEN 'won'
               WHEN r.state = 1 AND t.picks IS NOT NULL THEN 'lost'
               ELSE NULL END
             FROM rounds r WHERE r.address = t.round)
           WHERE t.round IN (${marks(part.length)})`,
        )
        .bind(...part),
    );
    await db.batch(stmts);
  }
}
