// Owned by workstream: profiles-stats. Pure player-statistics math, shared by the Worker
// (rollup, profile routes), the app, and the progression / leaderboards / insights workstreams.
// Additive changes only: other workstreams import these names.
//
// Every number here is a display of chain data (tickets, picks, results). Nothing in this file
// may ever decide a payout.
import { LEG_BEATS, LEG_MANUAL, LEGS, POOL_ORACLE } from "./domain";
import { score } from "./legs";

// ---------------------------------------------------------------------------------------------
// Counting

/** Correct calls out of total calls. Accuracy is always computed from a tally, never stored. */
export interface Tally {
  correct: number;
  total: number;
}

export const emptyTally = (): Tally => ({ correct: 0, total: 0 });

export function addTally(a: Tally, b: Tally): Tally {
  return { correct: a.correct + b.correct, total: a.total + b.total };
}

/** Share of correct calls, 0..1, or null when there were no calls (never show "0%" for nothing). */
export function accuracy(t: Tally): number | null {
  return t.total > 0 ? t.correct / t.total : null;
}

/** Whole-number percent for display, or null. 0.615 -> 62. */
export function percent(t: Tally): number | null {
  const a = accuracy(t);
  return a === null ? null : Math.round(a * 100);
}

/**
 * Wilson score interval lower bound: "we are 95% sure the true accuracy is at least this".
 * A player with 3/3 right ranks below one with 61/100, because three calls prove little.
 * Returns 0 for no calls. z = 1.96 is the 95% two-sided normal quantile.
 */
export function wilsonLowerBound(correct: number, total: number, z = 1.96): number {
  if (total <= 0) return 0;
  const p = Math.min(Math.max(correct / total, 0), 1);
  const z2 = z * z;
  const centre = p + z2 / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
  return Math.max(0, (centre - margin) / (1 + z2 / total));
}

/**
 * Ranking order for "most accurate" lists: Wilson lower bound, then more calls, then the
 * smaller key (usually the wallet), so equal players always come out in the same order.
 */
export function compareByWilson(a: Tally & { key: string }, b: Tally & { key: string }): number {
  const d = wilsonLowerBound(b.correct, b.total) - wilsonLowerBound(a.correct, a.total);
  if (Math.abs(d) > 1e-12) return d;
  if (a.total !== b.total) return b.total - a.total;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------
// Calls and assets

/** What a call is about. `pair` = SOL against BTC; `other` = manual (sports) calls. */
export const CALL_ASSETS = ["SOL", "BTC", "pair", "other"] as const;
export type CallAsset = (typeof CALL_ASSETS)[number];

/** Oracle pools list their Pyth feeds in this order (ops/setup.mjs): feed 0 SOL, feed 1 BTC. */
export const FEED_ASSETS = ["SOL", "BTC"] as const;

/** The asset one leg is about. */
export function legAsset(
  leg: { kind: number; a: number; b?: number },
  poolKind: number = POOL_ORACLE,
): CallAsset {
  if (poolKind !== POOL_ORACLE || leg.kind === LEG_MANUAL) return "other";
  if (leg.kind === LEG_BEATS && leg.a !== leg.b) return "pair";
  return FEED_ASSETS[leg.a] ?? "other";
}

/** Bit i of `picks` set = the player said YES on leg i. */
export const pickedYes = (picks: number, leg: number): boolean => ((picks >> leg) & 1) === 1;

/** Per leg: did the ticket get it right? Length LEGS. */
export function callResults(picks: number, resultMask: number): boolean[] {
  return Array.from({ length: LEGS }, (_, i) => pickedYes(picks, i) === pickedYes(resultMask, i));
}

/** Accuracy excludes disabled calls but keeps each call's original bit position. */
export function scoredCalls(picks: number, resultMask: number, disabledMask = 0) {
  return callResults(picks, resultMask).flatMap((correct, leg) =>
    pickedYes(disabledMask, leg) ? [] : [{ leg, correct }],
  );
}

/** Calls right on one ticket, 0..5 (same as `score` in legs.ts). */
export const ticketScore = (picks: number, resultMask: number): number => score(picks, resultMask);

// ---------------------------------------------------------------------------------------------
// Market conditions

export const MARKET_CONDITIONS = ["calm", "normal", "wild"] as const;
export type MarketCondition = (typeof MARKET_CONDITIONS)[number];

/**
 * A usual 15-minute move in basis points, per asset. These are the thresholds of the live vault's
 * own "moves more than" calls (SOL 0.17%, BTC 0.13%), which were picked to be about a coin flip.
 */
export const TYPICAL_MOVE_BPS = { SOL: 17, BTC: 13 } as const;
/** Calm: every asset moved less than half its usual move. Wild: any moved more than twice. */
export const CALM_BELOW = 0.5;
export const WILD_ABOVE = 2;

/** Absolute price move between two prices with the same exponent, in basis points. */
export function moveBps(start: bigint | string | number, end: bigint | string | number): number {
  const s = Number(start);
  const e = Number(end);
  if (!Number.isFinite(s) || !Number.isFinite(e) || s === 0) return Number.NaN;
  return Math.abs((e - s) / s) * 10_000;
}

/**
 * Bucket a vault by how much SOL and BTC moved between lock and end. Missing prices are left
 * out; with no prices at all the vault has no condition (null), e.g. manual vaults.
 */
export function marketCondition(moves: {
  SOL?: number | null;
  BTC?: number | null;
}): MarketCondition | null {
  const ratios: number[] = [];
  for (const asset of FEED_ASSETS) {
    const m = moves[asset];
    if (m !== undefined && m !== null && Number.isFinite(m))
      ratios.push(m / TYPICAL_MOVE_BPS[asset]);
  }
  if (ratios.length === 0) return null;
  if (ratios.some((r) => r > WILD_ABOVE)) return "wild";
  if (ratios.every((r) => r < CALM_BELOW)) return "calm";
  return "normal";
}

// ---------------------------------------------------------------------------------------------
// Time buckets (UTC)

/** `YYYY-MM-DD` (UTC) for a unix time in seconds. */
export function dayKey(unixSec: number): string {
  return new Date(unixSec * 1000).toISOString().slice(0, 10);
}

/** Monday (UTC) of the week holding `unixSec`, as `YYYY-MM-DD`. */
export function weekKey(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const back = (d.getUTCDay() + 6) % 7; // days since Monday
  return dayKey(Math.floor(unixSec / 86_400) * 86_400 - back * 86_400);
}

/** Hour of day, 0..23 (UTC). */
export const hourOf = (unixSec: number): number => new Date(unixSec * 1000).getUTCHours();

// ---------------------------------------------------------------------------------------------
// Streaks and consistency

/** How many finished streaks `PlayerTotals.streakRuns` keeps. */
export const STREAK_RUNS_KEPT = 50;

/** A vault counts as a hit for streaks when the player's best ticket in it got this many right. */
export const STREAK_HIT_SCORE = 3;

export interface Streaks {
  /** Hits in a row up to the latest vault (0 after a miss). */
  current: number;
  /** Longest run of hits ever. Ties keep the earlier run (only the length is reported). */
  best: number;
  /** Every finished run of hits, oldest first (lengths >= 1), plus the current one if > 0. */
  runs: number[];
}

/** Streaks over a time-ordered list of hit / miss (one entry per vault). */
export function streaks(hits: readonly boolean[]): Streaks {
  let current = 0;
  let best = 0;
  const runs: number[] = [];
  for (const hit of hits) {
    if (hit) {
      current += 1;
      if (current > best) best = current;
    } else {
      if (current > 0) runs.push(current);
      current = 0;
    }
  }
  if (current > 0) runs.push(current);
  return { current, best, runs };
}

/** Extend streak state by one more vault (the incremental form of `streaks`). */
export function nextStreak(
  state: { current: number; best: number },
  hit: boolean,
): { current: number; best: number } {
  const current = hit ? state.current + 1 : 0;
  return { current, best: Math.max(state.best, current) };
}

export function mean(xs: readonly number[]): number | null {
  return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
}

/** Population standard deviation, or null for an empty list. */
export function stddev(xs: readonly number[]): number | null {
  const m = mean(xs);
  if (m === null) return null;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length);
}

/** Consistency needs this many settled tickets before it is shown. */
export const CONSISTENCY_MIN_TICKETS = 20;
/** Weeks with fewer calls than this are left out of consistency (too noisy). */
export const CONSISTENCY_MIN_WEEK_CALLS = 5;

/**
 * Consistency = standard deviation of weekly accuracy, in percentage points (lower = steadier).
 * Null until the player has CONSISTENCY_MIN_TICKETS settled tickets and two usable weeks.
 */
export function consistency(weeks: readonly Tally[], settledTickets: number): number | null {
  if (settledTickets < CONSISTENCY_MIN_TICKETS) return null;
  const accs = weeks
    .filter((w) => w.total >= CONSISTENCY_MIN_WEEK_CALLS)
    .map((w) => (w.correct / w.total) * 100);
  if (accs.length < 2) return null;
  return stddev(accs);
}

// ---------------------------------------------------------------------------------------------
// Folding settled tickets into totals (the rollup and the full rebuild both use this)

/** One settled or voided ticket, with everything stats need. Built from the indexer's rows. */
export interface TicketFact {
  ticket: string;
  wallet: string;
  round: string;
  pool: string;
  /** Vault mode (`modeForPool`), "classic" until vault-modes lands. */
  mode: string;
  /** Lock time of the vault (unix s); orders vaults for streaks. */
  lockTs: number;
  /** Settle or void time (unix s); used for daily and weekly buckets. */
  settledAt: number;
  void: boolean;
  picks: number;
  /** Null for voided vaults. */
  resultMask: number | null;
  /** Asset of each of the five legs. */
  assets: readonly CallAsset[];
  /** Bit i marks a disabled leg, excluded from accuracy and streaks. */
  disabledMask?: number;
  condition: MarketCondition | null;
  /** Owner payout in base units (play-USDC x 1e6), from settle share or claim. */
  payout: number;
}

export interface BestRound {
  round: string;
  score: number;
  payout: number;
  lockTs: number;
}

/** Everything `player_stats` holds for one wallet (see the profiles-stats migration). */
export interface PlayerTotals {
  wallet: string;
  /** Distinct vaults with at least one settled ticket. */
  vaults: number;
  /** Settled tickets (voided ones are counted apart and never in accuracy). */
  tickets: number;
  voided: number;
  calls: Tally;
  /** Tickets with every active call right. */
  perfect: number;
  byAsset: Record<CallAsset, Tally>;
  /** YES picks: how often the player said YES, and how often YES was right. */
  yes: Tally;
  no: Tally;
  byMode: Record<string, Tally>;
  byCondition: Record<MarketCondition, Tally>;
  /** Calls by UTC hour the vault locked, 24 entries. */
  byHour: Tally[];
  /** Calls by ISO week (Monday `YYYY-MM-DD`). */
  byWeek: Record<string, Tally>;
  /** Exact ticket counts, including modes with fewer than five active calls. */
  ticketsByWeek?: Record<string, number>;
  streak: { current: number; best: number };
  /** Finished runs of hits, oldest first, the last STREAK_RUNS_KEPT (streak history). */
  streakRuns?: number[];
  /** Best vault: most calls right, then biggest payout, then the earliest. */
  bestRound: BestRound | null;
  /** Last vault counted for streaks: lock time and that vault's best score. */
  lastRound: { round: string; lockTs: number; score: number } | null;
  firstPlayedAt: number | null;
  lastPlayedAt: number | null;
  payout: number;
}

export function emptyTotals(wallet: string): PlayerTotals {
  return {
    wallet,
    vaults: 0,
    tickets: 0,
    voided: 0,
    calls: emptyTally(),
    perfect: 0,
    byAsset: { SOL: emptyTally(), BTC: emptyTally(), pair: emptyTally(), other: emptyTally() },
    yes: emptyTally(),
    no: emptyTally(),
    byMode: {},
    byCondition: { calm: emptyTally(), normal: emptyTally(), wild: emptyTally() },
    byHour: Array.from({ length: 24 }, emptyTally),
    byWeek: {},
    streak: { current: 0, best: 0 },
    bestRound: null,
    lastRound: null,
    firstPlayedAt: null,
    lastPlayedAt: null,
    payout: 0,
  };
}

const bump = (t: Tally, correct: boolean) => {
  t.total += 1;
  if (correct) t.correct += 1;
};

/** Facts in vault order: lock time, then round address, then ticket address. */
export function compareFacts(a: TicketFact, b: TicketFact): number {
  if (a.lockTs !== b.lockTs) return a.lockTs - b.lockTs;
  if (a.round !== b.round) return a.round < b.round ? -1 : 1;
  return a.ticket < b.ticket ? -1 : a.ticket > b.ticket ? 1 : 0;
}

/**
 * True when `facts` can be added to `totals` incrementally: every new settled vault comes after
 * the last one counted. Otherwise the streak would be wrong; recompute from all facts instead.
 */
export function canAppend(totals: PlayerTotals, facts: readonly TicketFact[]): boolean {
  const last = totals.lastRound;
  if (!last) return true;
  return facts.every(
    (f) => f.void || f.lockTs > last.lockTs || (f.lockTs === last.lockTs && f.round > last.round),
  );
}

/**
 * Add settled tickets to totals. Pass facts for vaults after `totals.lastRound` (see
 * `canAppend`), or all of a wallet's facts onto `emptyTotals` (a full recompute). Returns a new
 * object; the input is not changed. Voided tickets only count in `voided`.
 */
export function foldFacts(totals: PlayerTotals, facts: readonly TicketFact[]): PlayerTotals {
  const t: PlayerTotals = JSON.parse(JSON.stringify(totals));
  const settled = facts.filter((f) => !f.void && f.resultMask !== null).sort(compareFacts);
  t.voided += facts.length - settled.length;
  // Group by vault so a vault with several tickets counts once for vaults and streaks.
  let i = 0;
  while (i < settled.length) {
    const first = settled[i] as TicketFact;
    let j = i;
    let roundBest = -1;
    let roundPayout = 0;
    let hit = false;
    while (j < settled.length && (settled[j] as TicketFact).round === first.round) {
      const f = settled[j] as TicketFact;
      const mask = f.resultMask as number;
      const calls = scoredCalls(f.picks, mask, f.disabledMask);
      const correct = calls.filter((call) => call.correct).length;
      t.tickets += 1;
      if (calls.length > 0 && correct === calls.length) t.perfect += 1;
      hit ||= isStreakHit(correct, calls.length);
      t.payout += f.payout;
      roundPayout += f.payout;
      // Keep the existing on-chain 0–5 score for the best-round display.
      const score = ticketScore(f.picks, mask);
      if (score > roundBest) roundBest = score;
      t.byMode[f.mode] ??= emptyTally();
      const mode = t.byMode[f.mode] as Tally;
      const wk = weekKey(f.settledAt);
      t.byWeek[wk] ??= emptyTally();
      const week = t.byWeek[wk] as Tally;
      t.ticketsByWeek ??= {};
      t.ticketsByWeek[wk] = (t.ticketsByWeek[wk] ?? week.total / LEGS) + 1;
      const hour = t.byHour[hourOf(f.lockTs)] as Tally;
      for (const { correct: ok, leg } of calls) {
        bump(t.calls, ok);
        bump(t.byAsset[f.assets[leg] ?? "other"], ok);
        bump(pickedYes(f.picks, leg) ? t.yes : t.no, ok);
        bump(mode, ok);
        bump(week, ok);
        bump(hour, ok);
        if (f.condition) bump(t.byCondition[f.condition], ok);
      }
      t.firstPlayedAt =
        t.firstPlayedAt === null ? f.settledAt : Math.min(t.firstPlayedAt, f.settledAt);
      t.lastPlayedAt =
        t.lastPlayedAt === null ? f.settledAt : Math.max(t.lastPlayedAt, f.settledAt);
      j++;
    }
    t.vaults += 1;
    if (!hit && t.streak.current > 0) {
      t.streakRuns = [...(t.streakRuns ?? []), t.streak.current].slice(-STREAK_RUNS_KEPT);
    }
    t.streak = nextStreak(t.streak, hit);
    t.lastRound = { round: first.round, lockTs: first.lockTs, score: roundBest };
    const b = t.bestRound;
    if (!b || roundBest > b.score || (roundBest === b.score && roundPayout > b.payout)) {
      t.bestRound = {
        round: first.round,
        score: roundBest,
        payout: roundPayout,
        lockTs: first.lockTs,
      };
    }
    i = j;
  }
  return t;
}

/** Apply the classic three-of-five threshold as a proportion of active calls. */
function isStreakHit(correct: number, calls: number): boolean {
  return calls > 0 && correct * LEGS >= calls * STREAK_HIT_SCORE;
}

/** Streak history (one hit/miss per vault, oldest first) from facts. */
export function vaultHits(facts: readonly TicketFact[]): boolean[] {
  const rounds = new Map<string, { lockTs: number; round: string; hit: boolean }>();
  for (const f of facts) {
    if (f.void || f.resultMask === null || rounds.get(f.round)?.hit) continue;
    const calls = scoredCalls(f.picks, f.resultMask, f.disabledMask);
    const correct = calls.filter((call) => call.correct).length;
    rounds.set(f.round, {
      lockTs: f.lockTs,
      round: f.round,
      hit: isStreakHit(correct, calls.length),
    });
  }
  return [...rounds.values()]
    .sort((a, b) => a.lockTs - b.lockTs || (a.round < b.round ? -1 : 1))
    .map((v) => v.hit);
}

// ---------------------------------------------------------------------------------------------
// Strengths and areas to improve: plain sentences from fixed rules (no AI)

/** A breakdown needs this many calls before it is called a strength or a weakness. */
export const INSIGHT_MIN_CALLS = 10;

const ASSET_LABEL: Record<CallAsset, string> = {
  SOL: "SOL calls",
  BTC: "BTC calls",
  pair: "SOL against BTC calls",
  other: "Match calls",
};

export interface Insights {
  strengths: string[];
  improvements: string[];
}

/**
 * Rules, in order: best and worst asset, YES vs NO, calm vs wild markets, best hour block.
 * Every sentence quotes the number it is based on, so a player can check it.
 */
export function insights(t: PlayerTotals): Insights {
  const strengths: string[] = [];
  const improvements: string[] = [];
  const pct = (x: Tally) => percent(x) as number;
  const usable = <K extends string>(rec: Record<K, Tally>) =>
    (Object.entries(rec) as [K, Tally][]).filter(([, v]) => v.total >= INSIGHT_MIN_CALLS);

  const assets = usable(t.byAsset).sort((a, b) => (accuracy(b[1]) ?? 0) - (accuracy(a[1]) ?? 0));
  const topAsset = assets[0];
  const lowAsset = assets[assets.length - 1];
  if (topAsset && assets.length >= 2) {
    strengths.push(`${ASSET_LABEL[topAsset[0]]}: ${pct(topAsset[1])}%, your best asset.`);
  }
  if (lowAsset && topAsset && assets.length >= 2 && pct(topAsset[1]) - pct(lowAsset[1]) >= 5) {
    improvements.push(
      `${ASSET_LABEL[lowAsset[0]]}: ${pct(lowAsset[1])}%, ${pct(topAsset[1]) - pct(lowAsset[1])} points behind your best.`,
    );
  }

  if (t.yes.total >= INSIGHT_MIN_CALLS && t.no.total >= INSIGHT_MIN_CALLS) {
    const y = pct(t.yes);
    const n = pct(t.no);
    if (Math.abs(y - n) >= 8) {
      const [hi, lo] = y > n ? ["YES", "NO"] : ["NO", "YES"];
      strengths.push(`Your ${hi} calls land ${Math.max(y, n)}% of the time.`);
      improvements.push(`Your ${lo} calls land ${Math.min(y, n)}% of the time.`);
    }
  }
  const all = t.yes.total + t.no.total;
  if (all >= INSIGHT_MIN_CALLS * 2) {
    const share = Math.round((t.yes.total / all) * 100);
    if (share >= 70)
      improvements.push(`You say YES on ${share}% of calls. NO pays the same when it lands.`);
    if (share <= 30)
      improvements.push(`You say NO on ${100 - share}% of calls. YES pays the same when it lands.`);
  }

  const conds = usable(t.byCondition);
  const calm = conds.find(([k]) => k === "calm")?.[1];
  const wild = conds.find(([k]) => k === "wild")?.[1];
  if (calm && wild) {
    const c = pct(calm);
    const w = pct(wild);
    if (w - c >= 8)
      strengths.push(`Wild markets suit you: ${w}% against ${c}% when prices are calm.`);
    if (c - w >= 8) improvements.push(`Wild markets: ${w}%, against ${c}% when prices are calm.`);
  }

  const blocks = [0, 6, 12, 18].map((start) => {
    const tally = t.byHour.slice(start, start + 6).reduce(addTally, emptyTally());
    return { start, tally };
  });
  const goodBlocks = blocks.filter((b) => b.tally.total >= INSIGHT_MIN_CALLS);
  if (goodBlocks.length >= 2) {
    const best = goodBlocks.reduce((a, b) =>
      (accuracy(b.tally) ?? 0) > (accuracy(a.tally) ?? 0) ? b : a,
    );
    const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
    strengths.push(
      `Best hours: ${hh(best.start)} to ${hh(best.start + 6)} UTC, ${pct(best.tally)}% right.`,
    );
  }

  if (t.streak.best >= 3)
    strengths.push(`Longest streak: ${t.streak.best} vaults in a row with 3+ calls right.`);
  return { strengths, improvements };
}
