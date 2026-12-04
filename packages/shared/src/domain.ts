/** TS mirrors of the on-chain accounts (programs/safecrack/src/state.rs).
 * Pubkeys are base58 strings; u64/i64 are bigint; feed ids are 32-byte arrays. */
export type Pubkey = string;

export const LEGS = 5;
export const MAX_FEEDS = 2;
export const LABEL_LEN = 48;
export const ALL_LEGS_MASK = 0b11111;
export const NONE = 0xffff_ffff_ffff_ffffn;
export const NO_SCORE = 255;

export const POOL_ORACLE = 0;
export const POOL_MANUAL = 1;
export const ROUND_OPEN = 0;
export const ROUND_SETTLED = 1;
export const ROUND_VOID = 2;
export const LEG_UP = 0;
export const LEG_BEATS = 1;
export const LEG_MOVES = 2;
export const LEG_MANUAL = 3;
/** Switched-off call (beginner vaults, ADR 0004 A): always resolves "no", tickets must pick "no". */
export const LEG_OFF = 4;

export interface Leg {
  kind: number;
  a: number;
  b: number;
  bps: number;
  label: number[]; // 48 bytes
}

export interface PricePoint {
  price: bigint;
  expo: number;
  /** 0 = not recorded yet. */
  publishTs: bigint;
}

export interface Pool {
  creator: Pubkey;
  poolId: number;
  kind: number;
  mint: Pubkey;
  vault: Pubkey;
  stake: bigint;
  posterCutBps: number;
  roundSecs: number;
  priceWindowSecs: number;
  maxConfBps: number;
  valveRounds: number;
  nFeeds: number;
  feedIds: number[][];
  feedAccounts: Pubkey[];
  legs: Leg[];
  resolver: Pubkey;
  firstLockTs: bigint;
  carry: bigint;
  nextRound: bigint;
  lastOpened: bigint;
  lastClosed: bigint;
  roundsWithoutWin: number;
  bump: number;
}

export interface Round {
  pool: Pubkey;
  id: bigint;
  prev: bigint;
  lockTs: bigint;
  endTs: bigint;
  state: number;
  start: PricePoint[];
  end: PricePoint[];
  hasResult: boolean;
  resultMask: number;
  pickCounts: number[]; // 32
  tickets: number;
  stakes: bigint;
  pot: bigint;
  paidScore: number;
  winners: number;
  share: bigint;
  bump: number;
}

export interface Ticket {
  round: Pubkey;
  owner: Pubkey;
  /** Bit i set = "yes" on leg i. */
  picks: number;
  hasPoster: boolean;
  poster: Pubkey;
  rentPayer: Pubkey;
  bump: number;
}
