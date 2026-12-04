// The round server's /state answer (ops/state.mjs, and the Worker's /api/v1/game/state).
// Money is in play-USDC base units (6 decimals); times are unix seconds.

export const FEEDS = ["SOL", "BTC"] as const;
export type Feed = (typeof FEEDS)[number];

/** One of the five calls. kind 0: `a` ends higher; 1: `a` beats `b`; 2: `a` moves more than `bps`. */
export interface Leg {
  kind: number;
  a: number;
  b: number;
  bps: number;
  label: string;
}

export interface PricePoint {
  price: number;
  publishTs: number;
}

export interface Round {
  id: number;
  lock: number;
  end: number;
  /** 0 open, 1 settled, 2 cancelled (refunded). */
  state: number;
  tickets: number;
  stakes: number;
  /** Tickets per combination, indexed by the 5-bit picks mask. */
  pickCounts: number[];
  start: (PricePoint | null)[];
  endPrices: (PricePoint | null)[];
  result: number | null;
  pot: number;
  winners: number;
  share: number;
  paidScore: number;
  /** The running vault only: what the five calls would be if it settled now. */
  liveMask?: number | null;
}

export interface Pool {
  address: string;
  stake: number;
  posterCutBps: number;
  roundSecs: number;
  carry: number;
  roundsWithoutWin: number;
  valveRounds: number;
  priceWindowSecs: number;
  roundsPlayed: number;
  legs: Leg[];
}

export interface Ticket {
  address: string;
  round?: string;
  roundId: number;
  owner: string;
  picks: number;
  poster: string | null;
}

export interface Me {
  usdc: number;
  hasTokenAccount: boolean;
  openTickets?: Ticket[];
}

export interface GameState {
  now: number;
  programId: string;
  pool: Pool;
  feeds?: Record<Feed, string>;
  /** Special vaults only: the asset behind each of the pool's feeds, e.g. ["BTC"] (a leg's a/b index it). */
  assets?: string[];
  prices: Record<Feed, PricePoint | null>;
  /** Vaults taking tickets, next to lock first. */
  taking: Round[];
  running: Round | null;
  recent: Round[];
  tickets: Ticket[];
  me?: Me;
}

/** The player's balance plus the address it belongs to. */
export type Player = Me & { address: string };

/** A ticket this browser bought, kept locally per wallet. */
export interface HistoryEntry {
  pool: string;
  roundId: number;
  picks: number;
  poster?: string | null;
  sig: string;
  at: number;
}

export interface BuyArgs {
  /** A special vault's pool (vault-modes); none means the main pool. */
  pool?: string;
  roundId: number;
  picks: number;
  poster?: string;
}

/** A pick per call: true yes, false no, null not set yet. */
export type Draft = (boolean | null)[];
