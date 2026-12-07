// The one scoring function for tournaments (F3.2.10). The Worker runs it for live standings and
// `ops/tournament-score.mjs` runs the very same file to build the prize tree, so a result can be
// recomputed by anyone. Its source hash goes into the on-chain `rules_hash` (ADR 0020).
//
// Rules of this file, because the hash makes every edit a new scoring version:
//   - pure: no clocks, no randomness, no I/O, no `Map` or `Set` iteration whose order matters;
//   - integers only, no floats;
//   - no imports except types, and no TypeScript that Node can't strip (no enums, no parameter
//     properties), so `node` loads this file directly from the ops script.
// Change a rule by adding a new `version`, never by editing what version 1 does.

export const SCORING_VERSION = 1;

/** Calls on a ticket (the program's LEGS). Written out so this file imports nothing. */
const LEGS = 5;
const ALL_LEGS = 0b11111;

export interface ScoringRules {
  version: 1;
  /** Points per correct call on the round's best ticket. */
  pointsPerCall: number;
  /** Extra points when every active call on that ticket is right. */
  perfectBonus: number;
  /** "none": tailed tickets score nothing (only your own calls count). */
  tails: "count" | "none";
  /** Keep only each wallet's best N rounds (null = all). Softens a missed round or a late start. */
  bestRounds: number | null;
  /** A wallet needs this many scored rounds to be ranked and paid. */
  minRounds: number;
}

export const DEFAULT_RULES: ScoringRules = {
  version: 1,
  pointsPerCall: 1,
  perfectBonus: 3,
  tails: "count",
  bestRounds: null,
  minRounds: 1,
};

export interface ScoreEntrant {
  wallet: string;
  /** Unix seconds. Tickets entered before this don't count (late joiners start fresh). */
  registeredAt: number;
}

export interface ScoreRound {
  address: string;
  /** Unix seconds when the round locked. */
  lockTs: number;
  /** Bit i set = call i resolved yes. */
  resultMask: number;
  /** Bit i set = call i is switched off (beginner vaults). */
  offMask: number;
  /** Settled with a result. Voided and open rounds don't count. */
  settled: boolean;
}

export interface ScoreTicket {
  address: string;
  wallet: string;
  round: string;
  picks: number;
  /** Unix seconds the ticket was entered. */
  at: number;
  slot: number;
  /** The ticket copies a poster (a tail). */
  tail: boolean;
  /** The caller zeroes this ticket (ADR 0011 wash-tail flag); published with the result. */
  zeroed?: boolean;
}

export interface ScoreInput {
  /** Rounds that locked in [start, end) count. */
  window: { start: number; end: number };
  entrants: readonly ScoreEntrant[];
  rounds: readonly ScoreRound[];
  tickets: readonly ScoreTicket[];
}

/** A wallet's best ticket in one round. */
export interface RoundBest {
  wallet: string;
  round: string;
  ticket: string;
  correct: number;
  perfect: boolean;
  points: number;
  at: number;
  slot: number;
}

export interface ScoreRow {
  wallet: string;
  /** 1-based, ties share a rank (1, 2, 2, 4). 0 for wallets under `minRounds`. */
  rank: number;
  points: number;
  /** Rounds the wallet scored in. */
  rounds: number;
  /** Rounds whose best ticket was perfect. */
  perfect: number;
  /** When the last scoring ticket was entered (0 if none). Earlier wins a tie. */
  lastAt: number;
  qualified: boolean;
}

const popcount = (n: number): number => {
  let c = 0;
  for (let x = n; x; x &= x - 1) c++;
  return c;
};

/** Calls right on a ticket among the calls that are switched on, and how many are on. */
export function ticketCorrect(
  picks: number,
  resultMask: number,
  offMask: number,
): { correct: number; active: number } {
  const on = ALL_LEGS & ~offMask;
  const active = popcount(on);
  const wrong = popcount((picks ^ resultMask) & on);
  return { correct: active - wrong, active };
}

/** No scoring ticket sorts last. */
const lastKey = (r: ScoreRow): number => (r.lastAt === 0 ? Number.MAX_SAFE_INTEGER : r.lastAt);

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Better of two tickets in a round: more points, then the earlier one, then address. */
const better = (a: RoundBest, b: RoundBest): boolean =>
  a.points !== b.points
    ? a.points > b.points
    : a.at !== b.at
      ? a.at < b.at
      : a.slot !== b.slot
        ? a.slot < b.slot
        : cmp(a.ticket, b.ticket) < 0;

/**
 * Each entrant's best scoring ticket per round. Input order doesn't matter. This is the
 * incremental unit: the Worker stores these rows and only re-reads a round once it settles.
 */
export function roundBests(rules: ScoringRules, input: ScoreInput): RoundBest[] {
  const reg = new Map<string, number>();
  for (const e of input.entrants) {
    const prev = reg.get(e.wallet);
    if (prev === undefined || e.registeredAt < prev) reg.set(e.wallet, e.registeredAt);
  }
  const rounds = new Map<string, ScoreRound>();
  for (const r of input.rounds) {
    if (r.settled && r.lockTs >= input.window.start && r.lockTs < input.window.end) {
      rounds.set(r.address, r);
    }
  }
  const best = new Map<string, RoundBest>();
  for (const t of input.tickets) {
    const round = rounds.get(t.round);
    const since = reg.get(t.wallet);
    if (!round || since === undefined || t.at < since || t.at >= round.lockTs) continue;
    if (t.zeroed || (rules.tails === "none" && t.tail)) continue;
    const { correct, active } = ticketCorrect(t.picks, round.resultMask, round.offMask);
    const perfect = active > 0 && correct === active;
    const points = correct * rules.pointsPerCall + (perfect ? rules.perfectBonus : 0);
    if (points <= 0) continue;
    const cand: RoundBest = {
      wallet: t.wallet,
      round: t.round,
      ticket: t.address,
      correct,
      perfect,
      points,
      at: t.at,
      slot: t.slot,
    };
    const key = `${t.wallet}|${t.round}`;
    const cur = best.get(key);
    if (!cur || better(cand, cur)) best.set(key, cand);
  }
  const out: RoundBest[] = [];
  for (const v of best.values()) out.push(v);
  return out.sort((a, b) => cmp(a.wallet, b.wallet) || cmp(a.round, b.round));
}

/** Totals, tie-breaks and ranks from round bests. `wallets` lists everyone who should appear. */
export function standingsFrom(
  rules: ScoringRules,
  wallets: readonly string[],
  bests: readonly RoundBest[],
): ScoreRow[] {
  const byWallet = new Map<string, RoundBest[]>();
  for (const w of wallets) byWallet.set(w, []);
  for (const b of bests) {
    const list = byWallet.get(b.wallet);
    if (list) list.push(b);
  }
  const rows: ScoreRow[] = [];
  for (const [wallet, list] of byWallet) {
    const ordered = [...list].sort(
      (a, b) => b.points - a.points || a.at - b.at || cmp(a.round, b.round),
    );
    const kept = rules.bestRounds === null ? ordered : ordered.slice(0, rules.bestRounds);
    let points = 0;
    let perfect = 0;
    let lastAt = 0;
    for (const b of kept) {
      points += b.points;
      if (b.perfect) perfect++;
      if (b.at > lastAt) lastAt = b.at;
    }
    rows.push({
      wallet,
      rank: 0,
      points,
      rounds: list.length,
      perfect,
      lastAt,
      qualified: list.length >= rules.minRounds && points > 0,
    });
  }
  // Order: qualified first, more points, earlier last scoring ticket, more rounds, wallet.
  rows.sort(
    (a, b) =>
      Number(b.qualified) - Number(a.qualified) ||
      b.points - a.points ||
      lastKey(a) - lastKey(b) ||
      b.rounds - a.rounds ||
      cmp(a.wallet, b.wallet),
  );
  // Rank 1, 2, 2, 4: wallets equal on points, last scoring time and rounds share a rank (their
  // prizes are split, see `splitPrizes`). The wallet order above only makes the list stable.
  let prev: ScoreRow | null = null;
  rows.forEach((r, i) => {
    if (!r.qualified) return;
    r.rank =
      prev && prev.points === r.points && prev.lastAt === r.lastAt && prev.rounds === r.rounds
        ? prev.rank
        : i + 1;
    prev = r;
  });
  return rows;
}

/** The whole tournament in one call: what the final prize tree is built from. */
export function scoreTournament(rules: ScoringRules, input: ScoreInput): ScoreRow[] {
  const wallets = [...new Set(input.entrants.map((e) => e.wallet))].sort(cmp);
  return standingsFrom(rules, wallets, roundBests(rules, input));
}

/**
 * Prize curve: `shares` are basis points of `total` for ranks 1..n (they must add up to 10_000 or
 * less; the rest stays unspent). Wallets that share a rank split the shares of the places they
 * cover, in whole units; leftover units go one each to the first wallets in wallet order.
 * Returns [wallet, amount] for every wallet paid, amounts above zero only.
 */
export function splitPrizes(
  rows: readonly ScoreRow[],
  total: bigint,
  shares: readonly number[],
): Array<[string, bigint]> {
  const paid: Array<[string, bigint]> = [];
  const ranked = rows.filter((r) => r.qualified && r.rank > 0);
  let i = 0;
  while (i < ranked.length) {
    let j = i;
    const rank = ranked[i]?.rank;
    while (j < ranked.length && ranked[j]?.rank === rank) j++;
    // Places i..j-1 (0-based) are tied; their combined share, split evenly.
    let bps = 0;
    for (let p = i; p < j && p < shares.length; p++) bps += shares[p] ?? 0;
    if (bps === 0) break;
    const pool = (total * BigInt(bps)) / 10_000n;
    const each = pool / BigInt(j - i);
    let extra = pool - each * BigInt(j - i);
    for (let p = i; p < j; p++) {
      const amount = each + (extra > 0n ? 1n : 0n);
      if (extra > 0n) extra--;
      const row = ranked[p];
      if (row && amount > 0n) paid.push([row.wallet, amount]);
    }
    i = j;
  }
  return paid;
}

/** Whole calls on a ticket that are on (for the app's "what this ticket scored" line). */
export const CALLS_PER_TICKET = LEGS;

/**
 * Canonical JSON of the rules (fixed key order) so the same rules always hash the same.
 * `rules_hash` on chain = sha256("safecrack-tournament-v1" | sha256(this file's bytes) |
 * sha256(canonicalRules(rules))); `scripts/create-tournament.mjs` computes it (ADR 0020).
 */
export function canonicalRules(r: ScoringRules): string {
  return JSON.stringify([
    r.version,
    r.pointsPerCall,
    r.perfectBonus,
    r.tails,
    r.bestRounds,
    r.minRounds,
  ]);
}
