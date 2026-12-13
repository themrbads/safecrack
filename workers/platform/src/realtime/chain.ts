// Owned by workstream: realtime. Minimal chain reader for the VaultRoom fallback poll:
// two JSON-RPC calls (pool, then its unclosed rounds), plus one ticket scan per round whose
// ticket count went up. No Solana SDK, so the Worker bundle and CPU stay small.
// TODO(realtime): once platform-core lands packages/shared/src/accounts.ts and pdas.ts, import
// the decoders, base58 and PDA helpers from there and keep only the RPC/polling code here.
import { NONE, ROUND_SETTLED, ROUND_VOID } from "@safecrack/shared/domain";
import deployment from "../../../../deployments/devnet.json";
import { openTicketsOf, scanOrD1 } from "../lib/game/open-tickets";

export const PROGRAM_ID: string = deployment.programId;
export const DEFAULT_RPC_URL = "https://api.devnet.solana.com";

// Anchor account discriminators (idl/safecrack.json).
const DISC = {
  Pool: [241, 154, 109, 4, 17, 177, 109, 188],
  Round: [87, 127, 165, 51, 73, 78, 116, 174],
  Ticket: [41, 228, 24, 165, 78, 90, 235, 200],
} as const;

// ---------------------------------------------------------------- base58

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MAP = new Map([...ALPHABET].map((c, i) => [c, i]));

export function base58Encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}

export function base58Decode(s: string): Uint8Array {
  let n = 0n;
  for (const c of s) {
    const v = MAP.get(c);
    if (v === undefined) throw new Error("bad base58");
    n = n * 58n + BigInt(v);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== "1") break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

/** True for a base58 string that decodes to 32 bytes (a Solana address). */
export function isPubkey(s: string): boolean {
  if (s.length < 32 || s.length > 44) return false;
  try {
    return base58Decode(s).length === 32;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- PDAs

const P = 2n ** 255n - 19n;
const D = (((-121665n * modPow(121666n, P - 2n)) % P) + P) % P;

function modPow(b: bigint, e: bigint): bigint {
  let r = 1n;
  let x = ((b % P) + P) % P;
  let k = e;
  while (k > 0n) {
    if (k & 1n) r = (r * x) % P;
    x = (x * x) % P;
    k >>= 1n;
  }
  return r;
}

/** Whether 32 bytes are a valid compressed ed25519 point (PDAs must not be). */
export function isOnCurve(bytes: Uint8Array): boolean {
  let y = 0n;
  for (let i = 31; i >= 0; i--)
    y = (y << 8n) | BigInt(i === 31 ? (bytes[i] ?? 0) & 0x7f : (bytes[i] ?? 0));
  const sign = ((bytes[31] ?? 0) >> 7) & 1;
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const u = (y2 - 1n + P) % P;
  const v = (D * y2 + 1n) % P;
  if (u === 0n) return sign === 0; // x = 0
  // x^2 = u/v has a root iff u/v is a square mod p, and u/v = u*v / v^2 is a square iff u*v
  // is. Euler's criterion on u*v needs one modPow instead of two (no inverse of v).
  return modPow((u * v) % P, (P - 1n) / 2n) === 1n;
}

const enc = new TextEncoder();
const PDA_MARKER = enc.encode("ProgramDerivedAddress");

export async function findProgramAddress(seeds: Uint8Array[], programId: string): Promise<string> {
  const program = base58Decode(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const parts = [...seeds, Uint8Array.of(bump), program, PDA_MARKER];
    const buf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      buf.set(p, o);
      o += p.length;
    }
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
    if (!isOnCurve(hash)) return base58Encode(hash);
  }
  throw new Error("no PDA bump");
}

function u64le(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
}

/** Somewhere to keep derived addresses across isolates (the VaultRoom passes its SQLite). */
export interface PdaStore {
  get(key: string): string | undefined;
  set(key: string, address: string): void;
}

const roundPdaCache = new Map<string, string>();

/**
 * A round's address. Deriving costs ~0.4 ms of CPU per bump tried (about 2 on average), so
 * each one is derived once: kept in isolate memory and, when given, in `store`.
 */
export async function roundPda(
  pool: string,
  id: bigint,
  programId = PROGRAM_ID,
  store?: PdaStore,
): Promise<string> {
  const key = `${programId}:${pool}:${id}`;
  const hit = roundPdaCache.get(key) ?? store?.get(key);
  if (hit) {
    roundPdaCache.set(key, hit);
    return hit;
  }
  const addr = await findProgramAddress(
    [enc.encode("round"), base58Decode(pool), u64le(id)],
    programId,
  );
  if (roundPdaCache.size > 512) roundPdaCache.clear();
  roundPdaCache.set(key, addr);
  store?.set(key, addr);
  return addr;
}

// ---------------------------------------------------------------- decoding

class Reader {
  private o = 0;
  private readonly v: DataView;
  constructor(private readonly b: Uint8Array) {
    this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  skip(n: number) {
    this.o += n;
    return this;
  }
  u8() {
    return this.v.getUint8(this.o++);
  }
  u16() {
    const x = this.v.getUint16(this.o, true);
    this.o += 2;
    return x;
  }
  u32() {
    const x = this.v.getUint32(this.o, true);
    this.o += 4;
    return x;
  }
  u64() {
    const x = this.v.getBigUint64(this.o, true);
    this.o += 8;
    return x;
  }
  i64() {
    const x = this.v.getBigInt64(this.o, true);
    this.o += 8;
    return x;
  }
  pubkey() {
    const x = base58Encode(this.b.subarray(this.o, this.o + 32));
    this.o += 32;
    return x;
  }
}

function checkDisc(data: Uint8Array, disc: readonly number[], name: string) {
  if (data.length < 8 || disc.some((b, i) => data[i] !== b))
    throw new Error(`not a ${name} account`);
}

export interface ChainPool {
  stake: bigint;
  carry: bigint;
  nextRound: bigint;
  lastOpened: bigint;
  lastClosed: bigint;
}

export function decodePool(data: Uint8Array): ChainPool {
  checkDisc(data, DISC.Pool, "Pool");
  const r = new Reader(data).skip(8);
  r.skip(32 + 2 + 1 + 32 + 32); // creator, pool_id, kind, mint, vault
  const stake = r.u64();
  r.skip(2 + 4 + 4 + 2 + 1 + 1 + 64 + 64 + 5 * 53 + 32 + 8); // .. legs, resolver, first_lock_ts
  const carry = r.u64();
  const nextRound = r.u64();
  const lastOpened = r.u64();
  const lastClosed = r.u64();
  return { stake, carry, nextRound, lastOpened, lastClosed };
}

export interface ChainRound {
  id: bigint;
  prev: bigint;
  lockTs: number;
  endTs: number;
  state: number;
  hasResult: boolean;
  resultMask: number;
  pickCounts: number[];
  tickets: number;
  stakes: bigint;
  pot: bigint;
  winners: number;
}

export function decodeRound(data: Uint8Array): ChainRound {
  checkDisc(data, DISC.Round, "Round");
  const r = new Reader(data).skip(8 + 32);
  const id = r.u64();
  const prev = r.u64();
  const lockTs = Number(r.i64());
  const endTs = Number(r.i64());
  const state = r.u8();
  r.skip(2 * 20 * 2); // start, end price points
  const hasResult = r.u8() === 1;
  const resultMask = r.u8();
  const pickCounts = Array.from({ length: 32 }, () => r.u32());
  const tickets = r.u32();
  const stakes = r.u64();
  const pot = r.u64();
  r.skip(1); // paid_score
  const winners = r.u32();
  return {
    id,
    prev,
    lockTs,
    endTs,
    state,
    hasResult,
    resultMask,
    pickCounts,
    tickets,
    stakes,
    pot,
    winners,
  };
}

export interface ChainTicket {
  ticket: string;
  round: string;
  owner: string;
  picks: number;
}

export function decodeTicket(address: string, data: Uint8Array): ChainTicket {
  checkDisc(data, DISC.Ticket, "Ticket");
  const r = new Reader(data).skip(8);
  const round = r.pubkey();
  const owner = r.pubkey();
  return { ticket: address, round, owner, picks: r.u8() };
}

export const isClosedState = (s: number) => s === ROUND_SETTLED || s === ROUND_VOID;

// ---------------------------------------------------------------- RPC

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

type AccountInfo = { data: [string, string] } | null;

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(4_000),
  });
  if (!res.ok) throw new Error(`rpc ${method} http ${res.status}`);
  const body = (await res.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(`rpc ${method}: ${body.error.message}`);
  return body.result as T;
}

export interface ChainVault {
  pool: ChainPool;
  /** Unclosed rounds plus the newest closed one, and any extra ids asked for. Keyed by id. */
  rounds: Map<string, ChainRound>;
}

/** What the room needs from chain. Swappable in tests. */
export interface ChainSource {
  readVault(pool: string, extraRoundIds: string[]): Promise<ChainVault>;
  ticketsOfRound(pool: string, roundId: string): Promise<ChainTicket[]>;
}

/** How many unclosed rounds to read at most (normally 1 to 3 are open). */
const MAX_ROUNDS = 6;

export function rpcChainSource(
  rpcUrl: string,
  programId = PROGRAM_ID,
  store?: PdaStore,
  /** With it, a refused ticket scan falls back to the indexer's D1 tickets (open-tickets.ts). */
  db?: D1Database,
): ChainSource {
  return {
    async readVault(pool, extraRoundIds) {
      const info = await rpc<{ value: AccountInfo }>(rpcUrl, "getAccountInfo", [
        pool,
        { encoding: "base64", commitment: "confirmed" },
      ]);
      if (!info.value) throw new Error("pool account not found");
      const p = decodePool(fromBase64(info.value.data[0]));
      const ids = new Set<bigint>(extraRoundIds.map((x) => BigInt(x)));
      if (p.lastOpened !== NONE) {
        const from = p.lastClosed === NONE ? 0n : p.lastClosed;
        for (let id = p.lastOpened; id >= from && p.lastOpened - id < BigInt(MAX_ROUNDS); id--)
          ids.add(id);
      }
      const list = [...ids].slice(0, MAX_ROUNDS + extraRoundIds.length);
      const addrs = await Promise.all(list.map((id) => roundPda(pool, id, programId, store)));
      const rounds = new Map<string, ChainRound>();
      if (addrs.length) {
        const res = await rpc<{ value: AccountInfo[] }>(rpcUrl, "getMultipleAccounts", [
          addrs,
          { encoding: "base64", commitment: "confirmed" },
        ]);
        for (const acc of res.value) {
          if (!acc) continue;
          const r = decodeRound(fromBase64(acc.data[0]));
          rounds.set(r.id.toString(), r);
        }
      }
      return { pool: p, rounds };
    },
    async ticketsOfRound(pool, roundId) {
      const round = await roundPda(pool, BigInt(roundId), programId, store);
      const scan = async () => {
        const res = await rpc<{ pubkey: string; account: { data: [string, string] } }[]>(
          rpcUrl,
          "getProgramAccounts",
          [
            programId,
            {
              encoding: "base64",
              commitment: "confirmed",
              filters: [
                { memcmp: { offset: 0, bytes: base58Encode(Uint8Array.from(DISC.Ticket)) } },
                { memcmp: { offset: 8, bytes: round } },
              ],
            },
          ],
        );
        return res.map((a) => decodeTicket(a.pubkey, fromBase64(a.account.data[0])));
      };
      const fromD1 = db
        ? async (): Promise<ChainTicket[]> =>
            (await openTicketsOf(db, "round", round)).map((t) => ({
              ticket: t.address,
              round: t.round,
              owner: t.owner,
              picks: t.picks,
            }))
        : undefined;
      return scanOrD1(scan, fromD1);
    },
  };
}
