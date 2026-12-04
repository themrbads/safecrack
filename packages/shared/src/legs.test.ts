import { describe, expect, it } from "vitest";
import { LEG_BEATS, LEG_MOVES, LEG_UP, NO_SCORE } from "./domain";
import { bestScore, legResult, posterCut, score, scaled, split } from "./legs";

const pp = (price: bigint) => ({ price, expo: -8, publishTs: 1n });
const leg = (kind: number, a: number, b: number, bps: number) => ({ kind, a, b, bps });

describe("legs math (mirrors math.rs tests)", () => {
  it("up_is_strict", () => {
    const s = [pp(100n), pp(100n)];
    expect(legResult(leg(LEG_UP, 0, 0, 0), s, [pp(100n), pp(100n)])).toBe(false);
    expect(legResult(leg(LEG_UP, 0, 0, 0), s, [pp(101n), pp(100n)])).toBe(true);
  });

  it("beats_compares_percent_change", () => {
    const s = [pp(1_000_000_000_000n), pp(500_000_000_000_000n)];
    const e = [pp(1_010_000_000_000n), pp(504_000_000_000_000n)];
    expect(legResult(leg(LEG_BEATS, 0, 1, 0), s, e)).toBe(true);
    expect(legResult(leg(LEG_BEATS, 1, 0, 0), s, e)).toBe(false);
  });

  it("moves_uses_absolute_change", () => {
    const s = [pp(100_000n), pp(1n)];
    expect(legResult(leg(LEG_MOVES, 0, 0, 17), s, [pp(99_820n), pp(1n)])).toBe(true);
    expect(legResult(leg(LEG_MOVES, 0, 0, 17), s, [pp(100_170n), pp(1n)])).toBe(false);
  });

  it("different_exponents_compare_exactly", () => {
    const a = { price: 15n, expo: -1, publishTs: 1n };
    const b = { price: 150n, expo: -2, publishTs: 1n };
    expect(scaled(a)).toBe(scaled(b));
  });

  it("scores_and_valve", () => {
    expect(score(0b10110, 0b10110)).toBe(5);
    expect(score(0b10111, 0b10110)).toBe(4);
    const counts = new Array<number>(32).fill(0);
    counts[0b00110] = 2;
    counts[0b01001] = 3;
    expect(bestScore(counts, 0b10110)).toEqual([4, 2]);
    expect(bestScore(new Array<number>(32).fill(0), 0)).toEqual([NO_SCORE, 0]);
  });

  it("split_keeps_dust", () => {
    expect(split(100n, 3)).toEqual([33n, 1n]);
    expect(split(100n, 0)).toEqual([0n, 100n]);
    expect(posterCut(15_000_000n, 500)).toBe(750_000n);
  });
});
