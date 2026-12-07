// Owned by workstream: solana-extras. The two Pyth push-feed accounts the classic vault reads, and
// a TypeScript port of programs/safecrack/src/oracle.rs (`parse`), so the read side judges a
// price exactly the way the program does at settle time. Layout of `PriceUpdateV2` is the one the
// program documents (checked against the live devnet account on 2026-12-06: 134 bytes).
export interface OracleFeed {
  /** Index in the pool's feed list (ops/setup.mjs): 0 SOL, 1 BTC. */
  feed: number;
  symbol: string;
  /** Pyth price feed id, 32 bytes as hex. */
  feedId: string;
  /** The Pyth receiver account the program reads on devnet (ops/lib.mjs PYTH). */
  account: string;
}

export const ORACLE_FEEDS: readonly OracleFeed[] = [
  {
    feed: 0,
    symbol: "SOL/USD",
    feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
    account: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE",
  },
  {
    feed: 1,
    symbol: "BTC/USD",
    feedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
    account: "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo",
  },
];

/** The classic pool's `price_window_secs` (ops/setup.mjs): a price older than this is stale. */
export const PRICE_WINDOW_SECS = 180;
/** The classic pool's `max_conf_bps`: wider than this and the program refuses the price. */
export const MAX_CONF_BPS = 50;
/** A feed whose last check is older than this is reported stale, whatever its price says. */
export const CHECK_MAX_AGE_SECS = 15 * 60;

const LEVEL_OFFSET = 40;
const LEVEL_FULL = 1;
const FEED_ID = 41;
const PRICE = 73;
const CONF = 81;
const EXPO = 89;
const PUBLISH_TIME = 93;
export const MIN_LEN = 101;
/** sha256("account:PriceUpdateV2")[..8], same as the program. */
const DISCRIMINATOR = [0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd];

export interface ParsedPrice {
  /** Scaled by 10^expo, kept as bigint so nothing is lost to floats. */
  price: bigint;
  conf: bigint;
  expo: number;
  /** Unix seconds. */
  publishTs: number;
}

export type ParseFailure =
  | "bad_length"
  | "bad_discriminator"
  | "not_fully_verified"
  | "wrong_feed"
  | "bad_price";

export class OracleParseError extends Error {
  constructor(readonly reason: ParseFailure) {
    super(`oracle account unusable: ${reason}`);
  }
}

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Same checks as the program's `parse`, except confidence is reported, not refused. */
export function parsePriceUpdate(data: Uint8Array, feedIdHex: string): ParsedPrice {
  if (data.length < MIN_LEN) throw new OracleParseError("bad_length");
  if (!DISCRIMINATOR.every((b, i) => data[i] === b))
    throw new OracleParseError("bad_discriminator");
  if (data[LEVEL_OFFSET] !== LEVEL_FULL) throw new OracleParseError("not_fully_verified");
  if (hex(data.subarray(FEED_ID, FEED_ID + 32)) !== feedIdHex)
    throw new OracleParseError("wrong_feed");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const price = view.getBigInt64(PRICE, true);
  const conf = view.getBigUint64(CONF, true);
  const expo = view.getInt32(EXPO, true);
  const publishTs = Number(view.getBigInt64(PUBLISH_TIME, true));
  if (price <= 0n || publishTs <= 0) throw new OracleParseError("bad_price");
  return { price, conf, expo, publishTs };
}

/** Confidence as basis points of the price (the program's `conf * 10_000 <= max_conf_bps * price`). */
export function confBps(price: bigint, conf: bigint): number {
  if (price <= 0n) return 0;
  // Two decimals of a basis point, as a float only at the very end.
  return Number((conf * 1_000_000n) / price) / 100;
}

export type Verdict = "fresh" | "stale" | "missing";

export interface HealthRow {
  feed: number;
  symbol: string;
  price: string | null;
  conf: string | null;
  expo: number | null;
  publish_ts: number | null;
  slot: number | null;
  read_state: "ok" | "missing" | "error";
  checked_at: number;
  last_ok_at: number | null;
  gap_since: number | null;
}

/**
 * The verdict is as of the last check, not "now": the job reads about every 5 minutes, so a
 * price that was fresh when checked is still fresh here. If the job itself stopped (a check older
 * than CHECK_MAX_AGE_SECS) or the last read failed, the stored value is shown as stale, never as
 * fresh. `missing` means there has never been a usable price.
 */
export function verdictOf(row: HealthRow | null, now: number): Verdict {
  if (!row || row.price === null || row.publish_ts === null) return "missing";
  if (row.read_state !== "ok") return "stale";
  if (now - row.checked_at > CHECK_MAX_AGE_SECS) return "stale";
  return row.checked_at - row.publish_ts > PRICE_WINDOW_SECS ? "stale" : "fresh";
}
