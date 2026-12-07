import { describe, expect, it } from "vitest";
import { SANDBOX_VAULTS, sandboxVerify } from "./public-fixtures";
import { picksPattern, recompute } from "./public-verify";

const LEGS = [
  { kind: 0, a: 0, b: 0, bps: 0 },
  { kind: 0, a: 1, b: 0, bps: 0 },
  { kind: 1, a: 0, b: 1, bps: 0 },
  { kind: 2, a: 0, b: 0, bps: 17 },
  { kind: 2, a: 1, b: 0, bps: 13 },
];
const price = (feed: number, phase: "start" | "end", p: number) => ({
  feed,
  phase,
  price: String(p),
  expo: -8,
  publishTs: phase === "start" ? 100 : 280,
});
const PRICES = [
  price(0, "start", 15_012_000_000),
  price(0, "end", 15_150_000_000),
  price(1, "start", 9_800_000_000_000),
  price(1, "end", 9_790_000_000_000),
];

describe("recompute", () => {
  it("works out the result, the winners and the share from prices and picks", () => {
    const counts = new Array<number>(32).fill(0);
    counts[13] = 2; // YNYYN
    counts[0] = 5;
    const r = recompute({ legs: LEGS, prices: PRICES, pickCounts: counts, pot: 100n });
    expect(r.result).toBe("YNYYN");
    expect(r).toMatchObject({ fullHouseWinners: 2, winners: 2, paidScore: 5, share: "50" });
  });

  it("rolls over when nobody is perfect, unless the valve is open", () => {
    const counts = new Array<number>(32).fill(0);
    counts[12] = 3; // one call off
    const shut = recompute({ legs: LEGS, prices: PRICES, pickCounts: counts, pot: 90n });
    expect(shut).toMatchObject({ winners: 0, paidScore: 255, share: "0" });
    const open = recompute({
      legs: LEGS,
      prices: PRICES,
      pickCounts: counts,
      pot: 90n,
      valveOpen: true,
    });
    expect(open).toMatchObject({ winners: 3, paidScore: 4, share: "30" });
  });

  it("gives nothing when a price is missing", () => {
    const r = recompute({
      legs: LEGS,
      prices: PRICES.slice(0, 3),
      pickCounts: new Array<number>(32).fill(0),
      pot: 1n,
    });
    expect(r.result).toBeNull();
  });

  it("formats picks call 1 first", () => {
    expect(picksPattern(1)).toBe("YNNNN");
    expect(picksPattern(31)).toBe("YYYYY");
  });

  it("agrees with the sandbox fixture", () => {
    const settled = SANDBOX_VAULTS.find((v) => v.status === "settled");
    if (!settled) throw new Error("no settled sandbox vault");
    const v = sandboxVerify(settled);
    expect(v.verified).toBe(true);
    expect(v.recomputed?.result).toBe(settled.result);
    expect(
      sandboxVerify(SANDBOX_VAULTS[0] as (typeof SANDBOX_VAULTS)[number]).recomputed,
    ).toBeNull();
  });
});
