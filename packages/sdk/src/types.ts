// Response shapes of the public API. Written by hand so this package has no runtime dependency
// on the monorepo; test/contract.test.ts fails when they drift from the zod schemas in
// packages/shared (the schemas are the source of truth).

/** Every list answers `{ data, next }`; `next` is the cursor of the following page, or null. */
export interface Page<T> {
  data: T[];
  next: string | null;
}

export interface PageParams {
  /** 1 to 100. */
  limit?: number;
  cursor?: string;
}

export type VaultStatus = "upcoming" | "active" | "settled" | "void";

export interface Question {
  n: number;
  label: string;
  asset: string;
}

export interface Vault {
  address: string | null;
  pool: string;
  /** u64 as text. */
  roundId: string | null;
  mode: string;
  status: VaultStatus;
  lockTs: number | null;
  endTs: number | null;
  /** Smallest unit of play-USDC, as text. */
  stake: string;
  tickets: number;
  questions: Question[];
}

export interface PricePoint {
  price: string;
  expo: number;
  value: number;
  publishTs: number;
}
export interface VaultPrice {
  asset: string;
  start: PricePoint | null;
  end: PricePoint | null;
  moveBps: number | null;
}

export interface VaultDetail extends Vault {
  closedAt: number | null;
  /** "YNYNY", question 1 first. Null until settled. */
  result: string | null;
  pot: string | null;
  winners: number | null;
  prices: VaultPrice[];
}

export interface VaultResult {
  address: string;
  roundId: string | null;
  status: VaultStatus;
  result: string | null;
  answers: { n: number; label: string; answer: "yes" | "no" | null }[];
  pot: string | null;
  winners: number | null;
  share: string | null;
  /** 0 to 5; 255 means nobody was paid and the pot rolled over. */
  paidScore: number | null;
  closedAt: number | null;
  prices: VaultPrice[];
}

export interface CrowdLeg {
  n: number;
  yes: number;
  no: number;
  yesPct: number | null;
  majority: "yes" | "no" | "tie" | null;
  consensus: boolean;
  majorityRight: boolean | null;
}
export interface VaultCrowd {
  address: string;
  roundId: string | null;
  status: VaultStatus;
  tickets: number;
  legs: CrowdLeg[];
  majorityRight: number | null;
  calls: number | null;
  crowdWrong: boolean | null;
  curve: { minutesBefore: number; tickets: number; yesPct: (number | null)[] }[];
}

/** A player as the API shows them. `wallet` is null when the owner hid it. */
export interface PublicPerson {
  handle: string | null;
  displayName: string | null;
  avatar: string;
  wallet: string | null;
}

export interface Profile {
  person: PublicPerson;
  bio: string | null;
  createdAt: number | null;
}

export interface Tally {
  correct: number;
  total: number;
  pct: number | null;
}
export interface PlayerStats {
  /** Null when the player's wallet is hidden. */
  stats: {
    totals: {
      vaults: number;
      tickets: number;
      voided: number;
      calls: number;
      correct: number;
      incorrect: number;
      perfect: number;
    };
    accuracy: {
      overall: Tally;
      wilson: number;
      byAsset: Record<string, Tally>;
      byMode: Record<string, Tally>;
      byCondition: Record<string, Tally>;
    };
    tendencies: { yes: Tally; no: Tally; yesShare: number | null };
    streak: { current: number; best: number };
    participation: {
      firstPlayedAt: number | null;
      lastPlayedAt: number | null;
      activeWeeks: number;
    };
    weekly: (Tally & { week: string })[];
  } | null;
  updatedAt: number | null;
}

export type BoardMetric = "accuracy" | "perfect" | "correct" | "tickets" | "streak" | "improved";
export interface BoardParams extends PageParams {
  /** daily, weekly, monthly, all, or a key such as `week:2026-12-01`. */
  period?: string;
  metric?: BoardMetric;
}
export interface BoardRow {
  rank: number;
  person: PublicPerson | null;
  score: number;
  calls: number;
  correct: number;
  accuracy: number | null;
  tickets: number;
  perfect: number;
  streak: number;
}
export interface Board {
  board: string;
  period: { key: string; kind: string; start: number; end: number };
  metric: string;
  minCalls: number;
  computedAt: number | null;
  stale: boolean;
  totals: {
    players: number;
    eligible: number;
    tickets: number;
    calls: number;
    correct: number;
    accuracy: number | null;
  };
  data: BoardRow[];
  next: string | null;
}

export type TournamentStatus = "upcoming" | "live" | "finished";
export interface Tournament {
  id: string;
  name: string;
  status: TournamentStatus;
  startsAt: number;
  endsAt: number;
  entrants: number;
}
export interface TournamentDetail extends Tournament {
  description: string;
  board: string;
}

export interface Health {
  ok: true;
  version: string;
  tier: "anonymous" | "sandbox" | "free" | "partner";
  key: string | null;
}
