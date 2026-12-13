// Owned by workstream: platform-core. Game read model for GET /api/v1/game/state, ported from
// ops/state.mjs with the same response shape. It reads the chain over RPC today; when the
// indexer's D1 read model lands, add a second GameReads implementation and switch getGameReads.
// Ticket lists use getProgramAccounts; when the RPC refuses it, they come from D1 (open-tickets.ts).
import {
  ACCOUNT_DISCRIMINATORS,
  decodePool,
  decodeRound,
  decodeTicket,
  labelText,
  type Leg,
  type PricePoint,
  type Round,
  roundPda,
  TICKET_OWNER_OFFSET,
  TICKET_ROUND_OFFSET,
  type Ticket,
} from "@safecrack/shared";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import {
  type Address,
  type Base64EncodedBytes,
  getBase58Decoder,
  getBase64Encoder,
  type ReadonlyUint8Array,
} from "@solana/kit";
import type { Env } from "../env";
import { ApiException } from "../errors";
import { log } from "../log";
import { memoAsync } from "../memo";
import { getRpc, type Rpc } from "../solana/rpc";
import { CRYPTO_POOL, deployment, MINT, NONE, PROGRAM_ID, PYTH } from "./deployment";
import { openTicketsOf, scanOrD1 } from "./open-tickets";

const CACHE_MS = 3_000;
const RECENT = 8;
const MAX_LIVE = 8;

export interface PriceView {
  price: number;
  publishTs: number;
}

export interface RoundView {
  id: number;
  lock: number;
  end: number;
  state: number;
  tickets: number;
  stakes: number;
  pickCounts: number[];
  start: (PriceView | null)[];
  endPrices: (PriceView | null)[];
  result: number | null;
  pot: number;
  winners: number;
  share: number;
  paidScore: number;
  liveMask?: number;
}

export interface TicketView {
  address: string;
  round: string;
  owner: string;
  picks: number;
  poster: string | null;
  roundId?: number;
}

export interface GlobalState {
  now: number;
  programId: string;
  pool: {
    address: string;
    stake: number;
    posterCutBps: number;
    roundSecs: number;
    carry: number;
    roundsWithoutWin: number;
    valveRounds: number;
    priceWindowSecs: number;
    roundsPlayed: number;
    legs: { kind: number; a: number; b: number; bps: number; label: string }[];
  };
  feeds: { SOL: string; BTC: string };
  /** Mode pools only: the asset behind each of the pool's feeds, e.g. ["BTC"] (leg a/b index it). */
  assets?: string[];
  prices: { SOL: PriceView | null; BTC: PriceView | null };
  taking: RoundView[];
  running: RoundView | null;
  recent: RoundView[];
  tickets: TicketView[];
}

export interface MyState {
  usdc: number;
  hasTokenAccount: boolean;
  openTickets: TicketView[];
}

export type GameState = GlobalState & { me?: MyState };

/** The seam between the API and where game data comes from (chain RPC now, D1 later). */
export interface GameReads {
  /** `pool` defaults to the main pool; others must be in GAME_POOLS (the route checks). */
  state(owner?: Address, pool?: Address): Promise<GameState>;
}

/** Round PDA in a pool, remembered per isolate (rounds are reused across requests). */
const roundAddressByKey = memoAsync(512, (key: string) => {
  const [pool, id] = key.split(":");
  return roundPda(PROGRAM_ID, pool as Address, Number(id));
});
export const roundAddress = (pool: Address, id: number) => roundAddressByKey(`${pool}:${id}`);
/** Round PDA in the crypto pool. */
export const cryptoRoundAddress = (id: number) => roundAddress(CRYPTO_POOL, id);

const nowSecs = () => Math.floor(Date.now() / 1000);
const b64 = (data: Base64EncodedBytes | string): ReadonlyUint8Array =>
  getBase64Encoder().encode(data);

/** Pyth PriceUpdateV2: price i64 @73, exponent i32 @89, publish time i64 @93. */
export function readPyth(data: ReadonlyUint8Array): PriceView {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const price = Number(v.getBigInt64(73, true));
  const expo = v.getInt32(89, true);
  return { price: price * 10 ** expo, publishTs: Number(v.getBigInt64(93, true)) };
}

const point = (p: PricePoint): PriceView | null =>
  p.publishTs === 0n
    ? null
    : { price: Number(p.price) * 10 ** p.expo, publishTs: Number(p.publishTs) };

export function legOutcome(leg: Pick<Leg, "kind" | "a" | "b" | "bps">, s: number[], e: number[]) {
  const at = (arr: number[], i: number) => arr[i] ?? Number.NaN;
  const ch = (i: number) => (at(e, i) - at(s, i)) / at(s, i);
  if (leg.kind === 0) return at(e, leg.a) > at(s, leg.a);
  if (leg.kind === 1) return ch(leg.a) > ch(leg.b);
  if (leg.kind === 2) return Math.abs(ch(leg.a)) * 10_000 > leg.bps;
  return null;
}

export const roundView = (id: number, r: Round): RoundView => ({
  id,
  lock: Number(r.lockTs),
  end: Number(r.endTs),
  state: r.state,
  tickets: r.tickets,
  stakes: Number(r.stakes),
  pickCounts: [...r.pickCounts],
  start: r.start.map(point),
  endPrices: r.end.map(point),
  result: r.hasResult ? r.resultMask : null,
  pot: Number(r.pot),
  winners: r.winners,
  share: Number(r.share),
  paidScore: r.paidScore,
});

const ticketView = (address: string, t: Ticket): TicketView => ({
  address,
  round: t.round,
  owner: t.owner,
  picks: t.picks,
  poster: t.hasPoster ? t.poster : null,
});

const TICKET_DISC_B58 = getBase58Decoder().decode(Uint8Array.from(ACCOUNT_DISCRIMINATORS.Ticket));

async function ticketsWhere(
  rpc: Rpc,
  db: D1Database | undefined,
  offset: typeof TICKET_ROUND_OFFSET | typeof TICKET_OWNER_OFFSET,
  key: Address,
): Promise<TicketView[]> {
  const scan = async () => {
    const accounts = await rpc
      .getProgramAccounts(PROGRAM_ID, {
        encoding: "base64",
        filters: [
          { memcmp: { offset: 0n, bytes: TICKET_DISC_B58 as never, encoding: "base58" } },
          { memcmp: { offset: BigInt(offset), bytes: key as never, encoding: "base58" } },
        ],
      })
      .send();
    return accounts.map((a) => ticketView(a.pubkey, decodeTicket(b64(a.account.data[0]))));
  };
  const by = offset === TICKET_ROUND_OFFSET ? "round" : "owner";
  const fromD1 = db
    ? async (): Promise<TicketView[]> =>
        (await openTicketsOf(db, by, key)).map(({ address, round, owner, picks, poster }) => ({
          address,
          round,
          owner,
          picks,
          poster,
        }))
    : undefined;
  return scanOrD1(scan, fromD1);
}

/** Ids of rounds that may still be open: (lastClosed, lastOpened], newest first, at most 8. */
export function liveRoundIds(lastOpened: bigint, lastClosed: bigint): number[] {
  if (lastOpened === NONE) return [];
  const ids: number[] = [];
  for (let id = lastOpened; ids.length < MAX_LIVE && id >= 0n; id--) {
    if (lastClosed !== NONE && id <= lastClosed) break;
    ids.push(Number(id));
  }
  return ids;
}

export function recentRoundIds(lastClosed: bigint): number[] {
  if (lastClosed === NONE) return [];
  const top = Number(lastClosed);
  return Array.from({ length: Math.min(RECENT, top + 1) }, (_, i) => top - i);
}

/** Feed account -> asset name, for pools whose feeds aren't SOL then BTC (single-asset vaults). */
const ASSET_OF: Record<string, string> = { [PYTH.SOL]: "SOL", [PYTH.BTC]: "BTC" };

async function readGlobal(rpc: Rpc, poolAddr: Address, db?: D1Database): Promise<GlobalState> {
  const poolInfo = await rpc.getAccountInfo(poolAddr, { encoding: "base64" }).send();
  if (!poolInfo.value) throw new ApiException("upstream_unavailable", "Pool account not found");
  const pool = decodePool(b64(poolInfo.value.data[0]));
  const t = nowSecs();
  const legs = pool.legs.map((l) => ({
    kind: l.kind,
    a: l.a,
    b: l.b,
    bps: l.bps,
    label: labelText(l.label),
  }));

  // One batched read: candidate live rounds, recent closed rounds and both price feeds.
  const liveIds = liveRoundIds(pool.lastOpened, pool.lastClosed);
  const recentIds = recentRoundIds(pool.lastClosed);
  const roundAt$ = (id: number) => roundAddress(poolAddr, id);
  const roundAddrs = await Promise.all([...liveIds, ...recentIds].map(roundAt$));
  const { value: infos } = await rpc
    .getMultipleAccounts([...roundAddrs, PYTH.SOL, PYTH.BTC], { encoding: "base64" })
    .send();
  const roundAt = (i: number) => {
    const info = infos[i];
    return info ? decodeRound(b64(info.data[0])) : null;
  };

  const live: RoundView[] = [];
  liveIds.forEach((id, i) => {
    const r = roundAt(i);
    if (r && r.state === 0) live.unshift(roundView(id, r));
  });
  const recent: RoundView[] = [];
  recentIds.forEach((id, i) => {
    const r = roundAt(liveIds.length + i);
    if (r) recent.push(roundView(id, r));
  });
  const feedInfos = infos.slice(roundAddrs.length);
  const prices = feedInfos.map((f) => (f ? readPyth(b64(f.data[0])) : null));
  // Leg feed indexes are the pool's own feed order: [SOL, BTC] on the main pool, [BTC] on a
  // BTC-only vault. `assets` names them so the app can word the calls.
  const assets = pool.feedAccounts.slice(0, pool.nFeeds).map((f) => ASSET_OF[f] ?? f);
  const feedPrices = assets.map((n) => (n === "SOL" ? prices[0] : n === "BTC" ? prices[1] : null));

  const taking = live.filter((r) => t < r.lock);
  const running = live.find((r) => t >= r.lock) ?? null;
  if (running?.start.slice(0, pool.nFeeds).every(Boolean) && feedPrices.every(Boolean)) {
    const s = running.start.map((p) => p?.price ?? 0);
    const e = feedPrices.map((p) => p?.price ?? 0);
    running.liveMask = legs.reduce((m, leg, i) => (legOutcome(leg, s, e) ? m | (1 << i) : m), 0);
  }

  const ticketRounds = [...taking, ...(running ? [running] : [])];
  const ticketAddrs = await Promise.all(ticketRounds.map((r) => roundAt$(r.id)));
  const roundIdByKey = Object.fromEntries(ticketAddrs.map((a, i) => [a, ticketRounds[i]?.id]));
  const tickets = (
    await Promise.all(ticketAddrs.map((a) => ticketsWhere(rpc, db, TICKET_ROUND_OFFSET, a)))
  ).flat();
  for (const tk of tickets) tk.roundId = roundIdByKey[tk.round];

  return {
    now: t,
    programId: deployment.programId,
    pool: {
      address: poolAddr,
      stake: Number(pool.stake),
      posterCutBps: pool.posterCutBps,
      roundSecs: pool.roundSecs,
      carry: Number(pool.carry),
      roundsWithoutWin: pool.roundsWithoutWin,
      valveRounds: pool.valveRounds,
      priceWindowSecs: pool.priceWindowSecs,
      roundsPlayed: pool.lastClosed === NONE ? 0 : Number(pool.lastClosed) + 1,
      legs,
    },
    feeds: { SOL: PYTH.SOL, BTC: PYTH.BTC },
    ...(poolAddr === CRYPTO_POOL ? {} : { assets }),
    prices: { SOL: prices[0] ?? null, BTC: prices[1] ?? null },
    taking,
    running,
    recent,
    tickets,
  };
}

/** Raw token amount of an SPL token account (u64 at byte 64), or null if it doesn't exist. */
export async function tokenAmount(rpc: Rpc, account: Address): Promise<bigint | null> {
  const { value } = await rpc.getAccountInfo(account, { encoding: "base64" }).send();
  if (!value) return null;
  const data = b64(value.data[0]);
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true);
}

/** The owner's play-USDC associated token account, remembered per isolate. */
export const ownerTokenAccount = memoAsync(
  5_000,
  async (owner: Address): Promise<Address> =>
    (await findAssociatedTokenPda({ mint: MINT, owner, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0],
);

async function readMine(rpc: Rpc, owner: Address, db?: D1Database): Promise<MyState> {
  const ata = await ownerTokenAccount(owner);
  const [amount, openTickets] = await Promise.all([
    tokenAmount(rpc, ata),
    ticketsWhere(rpc, db, TICKET_OWNER_OFFSET, owner),
  ]);
  return { usdc: Number(amount ?? 0n), hasTokenAccount: amount !== null, openTickets };
}

// Per-isolate cache with request coalescing: every viewer in this isolate shares one chain
// read per 3 s. (The Cache API is per data center and not documented for workers.dev, and KV's
// 1k writes a day can't take a 3 s refresh, so memory is the right first layer.)
// One entry per pool (the main pool plus at most MAX_LIVE_POOLS mode pools).
const caches = new Map<string, { at: number; value: Promise<GlobalState> }>();

export function resetReadsCache(): void {
  caches.clear();
}

/** `DB` is optional: with it, ticket lists fall back to D1 when the RPC refuses the scan. */
export function chainReads(env: Pick<Env, "RPC_URL"> & Partial<Pick<Env, "DB">>): GameReads {
  const rpc = getRpc(env);
  const db = env.DB;
  return {
    async state(owner, pool = CRYPTO_POOL) {
      let cache = caches.get(pool);
      if (!cache || Date.now() - cache.at >= CACHE_MS) {
        const value = readGlobal(rpc, pool, db);
        cache = { at: Date.now(), value };
        caches.set(pool, cache);
        value.catch((err) => {
          if (caches.get(pool)?.value === value) caches.delete(pool);
          log("warn", "state read failed", { err: String(err) });
        });
      }
      const global = await cache.value;
      return owner ? { ...global, me: await readMine(rpc, owner, db) } : global;
    },
  };
}

export const getGameReads = (env: Env): GameReads => chainReads(env);
