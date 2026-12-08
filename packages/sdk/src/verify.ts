// Re-computes a settled round from the raw proof, so you do not have to trust our answer. This is
// a port of the pure math in packages/shared/src/legs.ts (itself a port of the Anchor program's
// math.rs); test/verify.test.ts runs both on the same inputs and they must agree.

const LEGS = 5;
const NO_SCORE = 255;
const LEG_UP = 0;
const LEG_BEATS = 1;
const LEG_MOVES = 2;
const LEG_MANUAL = 3;
const LEG_OFF = 4;
const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;

export interface ProofLeg {
  /** 0 up, 1 beats, 2 moves, 3 manual (resolver decides), 4 off. */
  kind: number;
  a: number;
  b: number;
  bps: number;
}
export interface ProofPrice {
  /** i64 as text. */
  price: string;
  expo: number;
  /** Pyth confidence interval, same exponent. */
  conf: string;
  publishTs: number;
}
/** The body of `GET /rounds/:roundId/verify`. */
export interface RoundProof {
  /** The round account on chain. */
  round: string;
  pool: string;
  roundId: string;
  /** Signature of the settle transaction, so you can open it in an explorer. */
  settleSignature: string | null;
  legs: ProofLeg[];
  start: ProofPrice[];
  end: ProofPrice[];
  resultMask: number;
  /** Tickets per pick pattern (32 entries, index = the five picks as bits). */
  pickCounts: number[];
  pot: string;
  /** The pool's safety valve as it stood before settling; null when the pool has none. */
  valve: { rounds: number; roundsWithoutWin: number } | null;
  paidScore: number;
  winners: number;
  share: string;
}

export interface ProofCheck {
  name: string;
  /** `skipped` when the proof cannot be recomputed (manual vaults). */
  status: "ok" | "failed" | "skipped";
  expected?: string;
  actual?: string;
}
export interface ProofReport {
  /** True when no check failed. */
  ok: boolean;
  checks: ProofCheck[];
  proof: RoundProof;
}

function scaled(p: ProofPrice): bigint {
  const shift = p.expo + 12;
  if (!Number.isInteger(shift) || shift < 0 || shift > 24) throw new Error("BadExponent");
  const price = BigInt(p.price);
  if (price < I64_MIN || price > I64_MAX) throw new Error("BadPrice");
  return price * 10n ** BigInt(shift);
}

const abs = (n: bigint) => (n < 0n ? -n : n);

function legResult(leg: ProofLeg, start: ProofPrice[], end: ProofPrice[]): boolean {
  const at = (arr: ProofPrice[], i: number): ProofPrice => {
    const p = arr[i];
    if (!p) throw new Error("BadLeg");
    return p;
  };
  if (leg.kind === LEG_OFF) return false;
  const sa = scaled(at(start, leg.a));
  const ea = scaled(at(end, leg.a));
  if (leg.kind === LEG_UP) return ea > sa;
  if (leg.kind === LEG_BEATS) {
    const sb = scaled(at(start, leg.b));
    const eb = scaled(at(end, leg.b));
    return (ea - sa) * sb > (eb - sb) * sa;
  }
  if (leg.kind === LEG_MOVES) return abs(ea - sa) * 10_000n > BigInt(leg.bps) * sa;
  throw new Error("BadLeg");
}

/** 5-bit mask, bit i set when call i resolved "yes". */
export function computeResultMask(
  legs: ProofLeg[],
  start: ProofPrice[],
  end: ProofPrice[],
): number {
  let mask = 0;
  legs.slice(0, LEGS).forEach((leg, i) => {
    if (legResult(leg, start, end)) mask |= 1 << i;
  });
  return mask;
}

function popcount(n: number): number {
  let c = 0;
  for (let x = n; x; x &= x - 1) c++;
  return c;
}

/** Number of calls a ticket with these picks got right. */
export function scoreTicket(picks: number, mask: number): number {
  return LEGS - popcount((picks ^ mask) & 0b11111);
}

/** Best score below a full house, and how many tickets reached it (255 and 0 when nobody did). */
export function bestScore(pickCounts: readonly number[], mask: number): [number, number] {
  for (let s = LEGS - 1; s >= 0; s--) {
    let count = 0;
    for (let p = 0; p < 32; p++) if (scoreTicket(p, mask) === s) count += pickCounts[p] ?? 0;
    if (count > 0) return [s, count];
  }
  return [NO_SCORE, 0];
}

/**
 * What the winners of a settled round are owed, as the program's `settle` decides it: tickets
 * that match all five calls split the pot; if there are none, the safety valve (when the pool
 * has one and enough rounds passed without a winner) pays the best score instead.
 */
export function computeWinners(
  pickCounts: readonly number[],
  mask: number,
  pot: bigint,
  valve: RoundProof["valve"] = null,
): { paidScore: number; winners: number; share: bigint } {
  const tickets = pickCounts.reduce((a, b) => a + b, 0);
  let paidScore = NO_SCORE;
  let winners = pickCounts[mask] ?? 0;
  if (winners > 0) {
    paidScore = LEGS;
  } else if (
    tickets > 0 &&
    valve &&
    valve.rounds > 0 &&
    valve.roundsWithoutWin + 1 >= valve.rounds
  ) {
    [paidScore, winners] = bestScore(pickCounts, mask);
  }
  return { paidScore, winners, share: winners > 0 ? pot / BigInt(winners) : 0n };
}

/** Pure check of a proof. `RoundsApi.verify` fetches the proof and calls this. */
export function verifyProof(proof: RoundProof): ProofReport {
  const checks: ProofCheck[] = [];
  const add = (name: string, expected: unknown, actual: unknown) =>
    checks.push({
      name,
      status: String(expected) === String(actual) ? "ok" : "failed",
      expected: String(expected),
      actual: String(actual),
    });
  const skip = (name: string) => checks.push({ name, status: "skipped" });

  const manual = proof.legs.slice(0, LEGS).some((l) => l.kind === LEG_MANUAL);
  const recorded = (side: ProofPrice[]) =>
    side.length > 0 && side.every((p) => Number.isInteger(p.publishTs) && p.publishTs > 0);
  checks.push({
    name: "prices recorded at start and end",
    status: manual || (recorded(proof.start) && recorded(proof.end)) ? "ok" : "failed",
  });
  const endsAfterStart = proof.start.every((p, i) => {
    const e = proof.end[i];
    return e !== undefined && e.publishTs >= p.publishTs;
  });
  checks.push({
    name: "end prices are not older than start prices",
    status: manual || endsAfterStart ? "ok" : "failed",
  });

  let mask = proof.resultMask;
  if (manual) {
    skip("result mask recomputed from prices");
  } else {
    try {
      mask = computeResultMask(proof.legs, proof.start, proof.end);
      add("result mask recomputed from prices", mask, proof.resultMask);
    } catch (e) {
      checks.push({
        name: "result mask recomputed from prices",
        status: "failed",
        actual: e instanceof Error ? e.message : "error",
      });
    }
  }

  checks.push({
    name: "pick counts have 32 entries",
    status: proof.pickCounts.length === 32 ? "ok" : "failed",
    expected: "32",
    actual: String(proof.pickCounts.length),
  });
  const w = computeWinners(proof.pickCounts, mask, BigInt(proof.pot), proof.valve);
  add("winners recomputed from tickets", w.winners, proof.winners);
  add("paid score", w.paidScore, proof.paidScore);
  add("share per winner", w.share, BigInt(proof.share));
  return { ok: checks.every((c) => c.status !== "failed"), checks, proof };
}
