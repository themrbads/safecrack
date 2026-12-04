// Ranking math (pure). One aggregate row per wallet in, ranked rows per metric out.
// The formula and its reasons are in docs/adr/0011-leaderboard-ranking-and-wash-tails.md.
import { wilsonLowerBound } from "@safecrack/shared/stats";

export const METRICS = [
  "accuracy",
  "perfect",
  "correct",
  "volume",
  "streak",
  "improved",
  "tailed",
] as const;
export type Metric = (typeof METRICS)[number];

/** Calls a wallet needs in the period to appear on any board (4 tickets). */
export const MIN_CALLS = 20;
/** Rows stored per board and metric. */
export const TOP_N = 200;
/** A vault counts for boards only with this many tickets from this many different wallets. */
export const MIN_VAULT_TICKETS = 3;
export const MIN_VAULT_OWNERS = 2;
/** A tailer counts toward a poster's "tailed" score only with this many calls in the period. */
export const MIN_TAILER_CALLS = MIN_CALLS;

/** One wallet's numbers in one period (from the aggregate query). */
export interface WalletAgg {
  wallet: string;
  tickets: number;
  calls: number;
  correct: number;
  perfect: number;
  /** Best run of vaults in a row with 3+ right, inside the period. */
  streak: number;
  /** Slot of the wallet's last counted ticket: the "earliest" tie-break. */
  lastSlot: number;
  /** Calls and correct in the previous period (for `improved`). */
  prevCalls: number;
  prevCorrect: number;
  /** First settled ticket is recent enough to count as a new player. */
  isNew: boolean;
  /** Distinct unlinked players (with MIN_TAILER_CALLS calls) who tailed this wallet's own picks. */
  tailed: number;
}

export interface RankedRow {
  wallet: string;
  score: number;
  rank: number;
  lastSlot: number;
  calls: number;
  correct: number;
  tickets: number;
  perfect: number;
  streak: number;
}

/** Scores are compared exactly in SQL (the board's order index), so snap float noise first. */
export const snap = (x: number) => Math.round(x * 1e12) / 1e12;

export const accuracyScore = (a: { correct: number; calls: number }) =>
  wilsonLowerBound(a.correct, a.calls);

/** The number a metric sorts on, or null when the wallet doesn't qualify for that board. */
export function metricScore(metric: Metric, a: WalletAgg): number | null {
  if (a.calls < MIN_CALLS) return null;
  switch (metric) {
    case "accuracy":
      return accuracyScore(a);
    case "perfect":
      return a.perfect > 0 ? a.perfect : null;
    case "correct":
      return a.correct;
    case "volume":
      return a.tickets;
    case "streak":
      return a.streak > 0 ? a.streak : null;
    case "improved": {
      if (!a.isNew || a.prevCalls < MIN_CALLS) return null;
      const d = accuracyScore(a) - wilsonLowerBound(a.prevCorrect, a.prevCalls);
      return d > 0 ? d : null;
    }
    case "tailed":
      return a.tailed > 0 ? a.tailed : null;
  }
}

/** Board order: score, then volume (tickets), then earliest last ticket, then wallet. */
export function compareRows(
  a: { score: number; tickets: number; lastSlot: number; wallet: string },
  b: { score: number; tickets: number; lastSlot: number; wallet: string },
): number {
  if (a.score !== b.score) return b.score - a.score;
  if (a.tickets !== b.tickets) return b.tickets - a.tickets;
  if (a.lastSlot !== b.lastSlot) return a.lastSlot - b.lastSlot;
  return a.wallet < b.wallet ? -1 : a.wallet > b.wallet ? 1 : 0;
}

/** Every qualifying wallet for `metric`, in board order (not cut to TOP_N). */
export function rankAll(metric: Metric, aggs: readonly WalletAgg[]): RankedRow[] {
  const scored: { a: WalletAgg; score: number }[] = [];
  for (const a of aggs) {
    const raw = metricScore(metric, a);
    if (raw !== null) scored.push({ a, score: snap(raw) });
  }
  scored.sort(
    (x, y) =>
      y.score - x.score ||
      y.a.tickets - x.a.tickets ||
      x.a.lastSlot - y.a.lastSlot ||
      (x.a.wallet < y.a.wallet ? -1 : x.a.wallet > y.a.wallet ? 1 : 0),
  );
  return scored.map(({ a, score }, i) => ({
    wallet: a.wallet,
    score,
    rank: i + 1,
    lastSlot: a.lastSlot,
    calls: a.calls,
    correct: a.correct,
    tickets: a.tickets,
    perfect: a.perfect,
    streak: a.streak,
  }));
}

/** 1-based position `score` would take among `sorted` scores (descending), ties going after. */
export function rankForScore(sortedDesc: readonly number[], score: number): number {
  let lo = 0;
  let hi = sortedDesc.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((sortedDesc[mid] as number) >= score - 1e-12) lo = mid + 1;
    else hi = mid;
  }
  return lo + 1;
}
