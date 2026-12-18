// A small fake chain for tests: accounts are real devnet bytes with fields patched in, and the
// ChainPort methods record what the crank asked for. No network anywhere.
import { decodePool, decodeRound } from "@safecrack/shared/accounts";
import { NONE } from "@safecrack/shared/domain";
import { roundPda } from "@safecrack/shared/pdas";
import type { EndpointStats } from "@safecrack/shared/rpc-failover";
import type { Address } from "@solana/kit";
import fx from "../../platform/test/fixtures/devnet-accounts.json";
import { PROGRAM } from "../src/chain/instructions";
import type { Blockhash, ChainPort, RawAccount, SignatureState } from "../src/chain/ports";
import { OPS_ADDRESS, POOLS } from "../src/deployment";

export const POOL = POOLS[0]?.address as string;
const b64 = (s: string) => Uint8Array.from(Buffer.from(s, "base64"));
const poolTemplate = b64(fx.pool.data);
const roundTemplate = b64(fx.rounds[0]?.data as string);

// Offsets into the account body (after the 8-byte discriminator), from the decoders in shared/accounts.ts.
const P = {
  roundSecs: 109,
  window: 113,
  nFeeds: 120,
  firstLock: 546,
  carry: 554,
  next: 562,
  opened: 570,
  closed: 578,
};
const R = {
  id: 32,
  prev: 40,
  lock: 48,
  end: 56,
  state: 64,
  start0: 65,
  start1: 85,
  end0: 105,
  end1: 125,
  hasResult: 145,
  tickets: 275,
};

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const u64 = (b: Uint8Array, at: number, v: bigint) => view(b).setBigUint64(8 + at, v, true);
const i64 = (b: Uint8Array, at: number, v: bigint) => view(b).setBigInt64(8 + at, v, true);

export interface PoolSpec {
  roundSecs?: number;
  window?: number;
  nFeeds?: number;
  firstLockTs?: number;
  carry?: bigint;
  nextRound?: number;
  lastOpened?: number | null;
  lastClosed?: number | null;
}
export function poolBytes(s: PoolSpec): Uint8Array {
  const b = poolTemplate.slice();
  view(b).setUint32(8 + P.roundSecs, s.roundSecs ?? 900, true);
  view(b).setUint32(8 + P.window, s.window ?? 60, true);
  b[8 + P.nFeeds] = s.nFeeds ?? 1;
  i64(b, P.firstLock, BigInt(s.firstLockTs ?? 0));
  u64(b, P.carry, s.carry ?? 0n);
  u64(b, P.next, BigInt(s.nextRound ?? 0));
  u64(b, P.opened, s.lastOpened == null ? NONE : BigInt(s.lastOpened));
  u64(b, P.closed, s.lastClosed == null ? NONE : BigInt(s.lastClosed));
  return b;
}

export interface RoundSpec {
  id: number;
  prev?: number | null;
  lockTs: number;
  endTs: number;
  state?: 0 | 1 | 2;
  start?: boolean;
  end?: boolean;
  hasResult?: boolean;
  tickets?: number;
}
export function roundBytes(s: RoundSpec): Uint8Array {
  const b = roundTemplate.slice();
  u64(b, R.id, BigInt(s.id));
  u64(b, R.prev, s.prev == null ? NONE : BigInt(s.prev));
  i64(b, R.lock, BigInt(s.lockTs));
  i64(b, R.end, BigInt(s.endTs));
  b[8 + R.state] = s.state ?? 0;
  for (const [at, on] of [
    [R.start0, s.start],
    [R.start1, s.start],
    [R.end0, s.end],
    [R.end1, s.end],
  ] as const)
    i64(b, at + 12, on ? 1_700_000_000n : 0n);
  b[8 + R.hasResult] = s.hasResult ? 1 : 0;
  view(b).setUint32(8 + R.tickets, s.tickets ?? 0, true);
  return b;
}

export const roundAddr = (id: number, pool = POOL) =>
  roundPda(PROGRAM, pool as Address, id) as Promise<string>;

export class FakeChain implements ChainPort {
  accountsMap = new Map<string, RawAccount>();
  slot = 1000;
  height = 100n;
  sent: string[] = [];
  errors: unknown[] = [];
  blockhashErrors: unknown[] = [];
  sigState: SignatureState = "confirmed";
  recent: { signature: string; blockTime: number | null; failed: boolean }[] = [];
  ticketsByRound = new Map<string, string[]>();
  reads = 0;
  hashes = 0;
  readErrors: unknown[] = [];
  /** Called after each accepted send with the number of sends so far: tests move the world forward. */
  onSend?: (n: number) => Promise<void> | void;

  set(address: string, data: Uint8Array, lamports = 1_000_000) {
    this.accountsMap.set(address, { data, lamports });
  }
  setPool(spec: PoolSpec, address = POOL) {
    this.set(address, poolBytes(spec));
  }
  async setRound(spec: RoundSpec, pool = POOL) {
    this.set(await roundAddr(spec.id, pool), roundBytes(spec));
  }
  /** Ops balance in SOL. */
  setOps(sol: number) {
    this.accountsMap.set(OPS_ADDRESS, { data: new Uint8Array(), lamports: Math.round(sol * 1e9) });
  }

  async accounts(keys: readonly string[]) {
    this.reads++;
    const e = this.readErrors.shift();
    if (e) throw e;
    return { slot: this.slot, items: keys.map((k) => this.accountsMap.get(k) ?? null) };
  }
  async ticketAddresses(round: string) {
    return this.ticketsByRound.get(round) ?? [];
  }
  async blockhash(): Promise<Blockhash> {
    this.hashes++;
    const e = this.blockhashErrors.shift();
    if (e) throw e;
    return {
      blockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi",
      lastValidBlockHeight: this.height + 150n,
      endpoint: 0,
    };
  }
  async blockHeight() {
    return this.height;
  }
  async send(wire: string) {
    const e = this.errors.shift();
    if (e) throw e;
    this.sent.push(wire);
    await this.onSend?.(this.sent.length);
    return `sig${this.sent.length}`;
  }
  async state() {
    return this.sigState;
  }
  async recentSignatures() {
    return this.recent;
  }
  stats(): EndpointStats[] {
    return [{ host: "rpc.test", calls: this.reads, failures: 0, coolingUntil: null }];
  }
}

export const NOW = 1_800_000_000;
export const TICKET_BYTES = Uint8Array.from(Buffer.from(fx.ticket.data, "base64"));
export const TICKET_ADDRS = [
  fx.ticket.address,
  fx.rounds[0]?.address as string,
  fx.rounds[1]?.address as string,
  fx.extraPdas[0]?.address as string,
];
export const noSleep = async () => {};

// A check that the patched bytes decode back to what was asked for (guards the offsets above).
export function selfCheck() {
  const p = decodePool(
    poolBytes({
      roundSecs: 900,
      window: 60,
      nFeeds: 2,
      firstLockTs: 5,
      carry: 7n,
      nextRound: 9,
      lastOpened: 8,
      lastClosed: null,
    }),
  );
  const r = decodeRound(
    roundBytes({ id: 12, prev: 11, lockTs: 100, endTs: 200, state: 1, start: true, tickets: 4 }),
  );
  return { p, r };
}
