// Owned by workstream: head-to-head. Types, constants and pure rules for duels, shared by the
// Worker and the app. No zod here (the app imports this file directly; request schemas are in
// challenge-schemas.ts). docs/adr/0024-head-to-head-challenges.md.
import { LEGS } from "./domain";
import type { ProfileCard } from "./handles";
import { score } from "./legs";

/** The program's marker for a side that never linked a ticket (state.rs NOT_LINKED). */
export const NOT_LINKED = 255;
/** The default (all zero) key the program uses for "nobody": an open challenge, a tie winner. */
export const NO_KEY = "11111111111111111111111111111111";

/** Stakes the app offers, in whole play-USDC. The program has no maximum (ADR 0024 A). */
export const STAKE_PRESETS = [5, 10, 25, 50] as const;
export const STAKE_MIN = 1;
export const STAKE_CAP = 100;
export const MESSAGE_MAX = 140;
/** Play-USDC has 6 decimals. */
export const STAKE_DECIMALS = 6;

/** Abuse limits (brief, "Budget and abuse"). */
export const MAX_PENDING_OUT = 10;
export const MAX_CREATED_PER_DAY = 20;
export const MAX_PENDING_PER_OPPONENT = 3;
export const DECLINE_COOLDOWN_SECS = 3_600;
/** No duel can be started this close to lock: a blockhash may outlive the round. */
export const LOCK_GUARD_SECS = 30;

/** Rivalry: at least this many settled duels, record within this many wins. */
export const RIVALRY_MIN_DUELS = 3;
export const RIVALRY_MAX_GAP = 2;
/** Challenge leaderboard: no rank under this many settled duels; top N rows; pair farming cap. */
export const BOARD_MIN_DUELS = 5;
export const BOARD_TOP_N = 50;
export const BOARD_WASH_PAIR_DUELS = 10;

export const CHALLENGE_STATUSES = [
  "invited",
  "accepted",
  "linked",
  "settled",
  "cancelled",
  "expired",
  "declined",
  "blocked",
] as const;
export type ChallengeStatus = (typeof CHALLENGE_STATUSES)[number];

/** Statuses that need nothing more from anyone. */
export const FINAL_STATUSES: readonly ChallengeStatus[] = [
  "settled",
  "cancelled",
  "declined",
  "blocked",
];

/** Calls right (0..5), or -1 for a side that never linked. Mirror of `math::duel_score`. */
export function duelScore(picks: number, mask: number): number {
  return picks === NOT_LINKED ? -1 : score(picks, mask);
}

export type DuelWinner = "challenger" | "opponent" | "refund";
export type RefundReason = "tie" | "void" | "unlinked";

export interface DuelOutcome {
  challengerScore: number;
  opponentScore: number;
  winner: DuelWinner;
  /** Why both stakes went back, when winner is "refund". */
  refund: RefundReason | null;
}

/**
 * What `settle_duel` does with a settled or voided round (programs/safecrack/src/lib.rs). A
 * voided round reports 0 and 0; an unlinked side reports -1 and the other side its real score, and
 * the winner is still nobody (ADR 0004 B).
 */
export function duelOutcome(a: {
  challengerPicks: number;
  opponentPicks: number;
  /** Null when the round was voided. */
  mask: number | null;
}): DuelOutcome {
  if (a.mask === null) {
    return { challengerScore: 0, opponentScore: 0, winner: "refund", refund: "void" };
  }
  const challengerScore = duelScore(a.challengerPicks, a.mask);
  const opponentScore = duelScore(a.opponentPicks, a.mask);
  if (a.challengerPicks === NOT_LINKED || a.opponentPicks === NOT_LINKED) {
    return { challengerScore, opponentScore, winner: "refund", refund: "unlinked" };
  }
  if (challengerScore === opponentScore) {
    return { challengerScore, opponentScore, winner: "refund", refund: "tie" };
  }
  return {
    challengerScore,
    opponentScore,
    winner: challengerScore > opponentScore ? "challenger" : "opponent",
    refund: null,
  };
}

/**
 * Display score: calls right out of the live calls. A beginner vault switches calls off and the
 * program counts them right for every ticket (ADR 0004 A), so they are taken out of both sides.
 */
export function displayScore(raw: number, off: number): { right: number; of: number } {
  if (raw < 0) return { right: 0, of: 0 };
  let offCount = 0;
  for (let x = off & 0b11111; x; x &= x - 1) offCount++;
  return { right: raw - offCount, of: LEGS - offCount };
}

/** Stake in whole tokens (6 decimals) to base units. */
export function stakeUnits(tokens: number): bigint {
  return BigInt(Math.round(tokens * 10 ** STAKE_DECIMALS));
}

/** Share token: 12 characters of base32 without look-alikes. No wallet, no counter. */
export const SHARE_TOKEN_PATTERN = /^[a-hjkmnp-z2-9]{12}$/;

/** App path of a challenge (also the public share path prefix is `/ch/`). */
export const challengePath = (id: string) => `/challenges/${id}`;
export const sharePath = (id: string) => `/ch/${id}`;
/** Head-to-head page of two handles. Handles only, never wallets. */
export const versusPath = (a: string, b: string) => `/vs/${a}/${b}`;

/** Both sides of one pair's record from the point of view of `a`. */
export interface Record3 {
  wins: number;
  losses: number;
  ties: number;
}

export interface ChallengeRound {
  /** Pool address (the vault) and the round's address and number. */
  pool: string;
  round: string;
  roundId: number | null;
  /** Unix seconds; null until the round row is indexed. */
  lockTs: number | null;
  /** Result mask once settled; null before, or when voided. */
  mask: number | null;
  voided: boolean;
  /** Mask of calls the vault switches off (beginner vaults), 0 otherwise. */
  offMask: number;
}

export interface ChallengeSide {
  card: ProfileCard | null;
  /** Picks copied into the duel, or null until linked. Public on chain once linked. */
  picks: number | null;
  /** Raw program score (-1 unlinked), once settled. */
  score: number | null;
}

export interface ChallengeView {
  /** The random share token. No wallet is in it. */
  id: string;
  status: ChallengeStatus;
  /** Whole play-USDC. */
  stake: number;
  message: string | null;
  open: boolean;
  createdAt: number;
  parentId: string | null;
  round: ChallengeRound;
  challenger: ChallengeSide;
  /** Null for an open challenge nobody accepted yet. */
  opponent: ChallengeSide | null;
  outcome: {
    winner: DuelWinner;
    refund: RefundReason | null;
    toChallenger: number;
    toOpponent: number;
  } | null;
  /** What the viewer can do now (the server decides; the app only shows buttons). */
  you: {
    side: "challenger" | "opponent" | null;
    canAccept: boolean;
    canDecline: boolean;
    canCancel: boolean;
    canLink: boolean;
    canSettle: boolean;
    canRematch: boolean;
  };
}

export interface RecordView {
  card: ProfileCard;
  wins: number;
  losses: number;
  ties: number;
  settled: number;
  /** Current streak: positive wins in a row, negative losses in a row. */
  streak: number;
  staked: number;
  won: number;
}

export interface VersusView {
  a: ProfileCard;
  b: ProfileCard;
  winsA: number;
  winsB: number;
  ties: number;
  settled: number;
  rivalry: boolean;
  lastAt: number | null;
  recent: ChallengeView[];
}

/** Is a pair a rivalry? `settled` counts duels where both sides linked. */
export function isRivalry(p: { winsA: number; winsB: number; settled: number }): boolean {
  return p.settled >= RIVALRY_MIN_DUELS && Math.abs(p.winsA - p.winsB) <= RIVALRY_MAX_GAP;
}

export interface BoardRow {
  rank: number;
  card: ProfileCard;
  wins: number;
  settled: number;
  /** 0..1 */
  winRate: number;
  won: number;
}
