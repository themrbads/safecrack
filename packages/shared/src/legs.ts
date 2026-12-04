/** TS port of the pure math in programs/safecrack/src/math.rs. */
import {
  ALL_LEGS_MASK,
  LEG_BEATS,
  LEG_MOVES,
  LEG_OFF,
  LEG_UP,
  LEGS,
  type Leg,
  MAX_FEEDS,
  NO_SCORE,
  type PricePoint,
} from "./domain";

const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;

/** Price in units of 1e-12 so feeds with different exponents compare exactly. */
export function scaled(p: Pick<PricePoint, "price" | "expo">): bigint {
  const shift = p.expo + 12;
  if (!Number.isInteger(shift) || shift < 0 || shift > 24) throw new Error("BadExponent");
  if (p.price < I64_MIN || p.price > I64_MAX) throw new Error("BadPrice");
  return p.price * 10n ** BigInt(shift);
}

const abs = (n: bigint) => (n < 0n ? -n : n);

export function legResult(
  leg: Pick<Leg, "kind" | "a" | "b" | "bps">,
  start: readonly PricePoint[],
  end: readonly PricePoint[],
): boolean {
  const at = (arr: readonly PricePoint[], i: number): PricePoint => {
    const p = i >= 0 && i < MAX_FEEDS ? arr[i] : undefined;
    if (!p) throw new Error("BadLeg");
    return p;
  };
  if (leg.kind === LEG_OFF) return false;
  const sa = scaled(at(start, leg.a));
  const ea = scaled(at(end, leg.a));
  switch (leg.kind) {
    case LEG_UP:
      return ea > sa;
    case LEG_BEATS: {
      const sb = scaled(at(start, leg.b));
      const eb = scaled(at(end, leg.b));
      // (ea - sa) / sa > (eb - sb) / sb, cross-multiplied
      return (ea - sa) * sb > (eb - sb) * sa;
    }
    case LEG_MOVES:
      return abs(ea - sa) * 10_000n > BigInt(leg.bps) * sa;
    default:
      throw new Error("BadLeg");
  }
}

/** Bits of the legs that are switched off; a ticket's picks must not set any of them. */
export function offMask(legs: readonly Pick<Leg, "kind">[]): number {
  return legs.reduce((m, leg, i) => (leg.kind === LEG_OFF ? m | (1 << i) : m), 0);
}

/** 5-bit mask, bit i set when leg i resolved "yes". */
export function resultMask(
  legs: readonly Pick<Leg, "kind" | "a" | "b" | "bps">[],
  start: readonly PricePoint[],
  end: readonly PricePoint[],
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

/** Number of legs a ticket got right. */
export function score(picks: number, mask: number): number {
  return LEGS - popcount((picks ^ mask) & ALL_LEGS_MASK);
}

/** Best score below a full house, and how many tickets reached it. */
export function bestScore(pickCounts: readonly number[], mask: number): [number, number] {
  for (let s = LEGS - 1; s >= 0; s--) {
    let count = 0;
    for (let p = 0; p < 32; p++) if (score(p, mask) === s) count += pickCounts[p] ?? 0;
    if (count > 0) return [s, count];
  }
  return [NO_SCORE, 0];
}

/** Equal share per winning ticket; the rounding dust stays in the pool. */
export function split(pot: bigint, winners: number): [bigint, bigint] {
  if (winners === 0) return [0n, pot];
  const w = BigInt(winners);
  const share = pot / w;
  return [share, pot - share * w];
}

export function posterCut(share: bigint, cutBps: number): bigint {
  return (share * BigInt(cutBps)) / 10_000n;
}
