import { describe, expect, it } from "vitest";
import { LEG_BEATS, LEG_MANUAL, LEG_MOVES, LEG_UP, POOL_MANUAL } from "./domain";
import {
  accuracy,
  type CallAsset,
  callResults,
  canAppend,
  compareByWilson,
  consistency,
  dayKey,
  emptyTotals,
  foldFacts,
  insights,
  legAsset,
  marketCondition,
  moveBps,
  percent,
  streaks,
  stddev,
  type TicketFact,
  vaultHits,
  weekKey,
  wilsonLowerBound,
} from "./stats";

const ASSETS: CallAsset[] = ["SOL", "BTC", "pair", "SOL", "BTC"];
let n = 0;
const fact = (over: Partial<TicketFact> = {}): TicketFact => ({
  ticket: `t${String(n++).padStart(4, "0")}`,
  wallet: "W",
  round: "r1",
  pool: "p",
  mode: "classic",
  lockTs: 1_796_390_400,
  settledAt: 1_796_391_300,
  void: false,
  picks: 0b11111,
  resultMask: 0b11111,
  assets: ASSETS,
  condition: "normal",
  payout: 0,
  ...over,
});

describe("accuracy", () => {
  it("is null with no calls, never 0%", () => {
    expect(accuracy({ correct: 0, total: 0 })).toBeNull();
    expect(percent({ correct: 0, total: 0 })).toBeNull();
  });
  it("rounds to whole percent", () => {
    expect(accuracy({ correct: 3, total: 5 })).toBe(0.6);
    expect(percent({ correct: 8, total: 13 })).toBe(62);
  });
});

describe("Wilson lower bound", () => {
  it("is 0 for no calls", () => expect(wilsonLowerBound(0, 0)).toBe(0));
  it("matches the textbook value", () => {
    // 8 of 10 at 95%: 0.4902 (Wilson 1927; e.g. Evan Miller's calculator)
    expect(wilsonLowerBound(8, 10)).toBeCloseTo(0.4902, 3);
    expect(wilsonLowerBound(0, 10)).toBe(0);
  });
  it("ranks a long good record above a short perfect one", () => {
    expect(wilsonLowerBound(61, 100)).toBeGreaterThan(wilsonLowerBound(3, 3));
  });
  it("breaks ties by more calls, then by key", () => {
    const rows = [
      { key: "b", correct: 5, total: 10 },
      { key: "a", correct: 5, total: 10 },
      { key: "c", correct: 10, total: 20 },
    ];
    expect(rows.sort(compareByWilson).map((r) => r.key)).toEqual(["c", "a", "b"]);
  });
});

describe("legs to assets", () => {
  it("maps the live crypto vault", () => {
    expect(legAsset({ kind: LEG_UP, a: 0, b: 0 })).toBe("SOL");
    expect(legAsset({ kind: LEG_UP, a: 1, b: 0 })).toBe("BTC");
    expect(legAsset({ kind: LEG_BEATS, a: 0, b: 1 })).toBe("pair");
    expect(legAsset({ kind: LEG_MOVES, a: 1, b: 0 })).toBe("BTC");
  });
  it("calls manual vaults other", () => {
    expect(legAsset({ kind: LEG_MANUAL, a: 0, b: 0 })).toBe("other");
    expect(legAsset({ kind: LEG_UP, a: 0, b: 0 }, POOL_MANUAL)).toBe("other");
  });
  it("compares picks with the result per leg", () => {
    expect(callResults(0b00111, 0b00101)).toEqual([true, false, true, true, true]);
  });
});

describe("market condition", () => {
  it("buckets by move against the usual move", () => {
    expect(marketCondition({ SOL: 5, BTC: 4 })).toBe("calm"); // both under half (8.5, 6.5)
    expect(marketCondition({ SOL: 9, BTC: 4 })).toBe("normal"); // SOL above half
    expect(marketCondition({ SOL: 10, BTC: 27 })).toBe("wild"); // BTC above 2 x 13
    expect(marketCondition({ SOL: 34, BTC: 1 })).toBe("normal"); // exactly 2 x is not wild
  });
  it("uses what it has and gives null with no prices", () => {
    expect(marketCondition({ SOL: 40 })).toBe("wild");
    expect(marketCondition({})).toBeNull();
    expect(marketCondition({ SOL: Number.NaN, BTC: null })).toBeNull();
  });
  it("computes a move in basis points", () => {
    expect(moveBps("10000", "10017")).toBeCloseTo(17);
    expect(moveBps(100n, 99n)).toBeCloseTo(100);
    expect(moveBps("0", "1")).toBeNaN();
  });
});

describe("time buckets", () => {
  it("uses UTC days and Monday weeks", () => {
    // 2026-12-04 is a Friday
    const fri = Date.UTC(2026, 11, 4, 23, 59) / 1000;
    expect(dayKey(fri)).toBe("2026-12-04");
    expect(weekKey(fri)).toBe("2026-11-30");
    expect(weekKey(Date.UTC(2026, 10, 30, 0, 0) / 1000)).toBe("2026-11-30");
    expect(weekKey(Date.UTC(2026, 11, 6, 23, 0) / 1000)).toBe("2026-11-30"); // Sunday
  });
});

describe("streaks", () => {
  it("handles empty and one", () => {
    expect(streaks([])).toEqual({ current: 0, best: 0, runs: [] });
    expect(streaks([true])).toEqual({ current: 1, best: 1, runs: [1] });
    expect(streaks([false])).toEqual({ current: 0, best: 0, runs: [] });
  });
  it("keeps best on a tie and resets current on a miss", () => {
    expect(streaks([true, true, false, true, true])).toEqual({ current: 2, best: 2, runs: [2, 2] });
    expect(streaks([true, true, true, false])).toEqual({ current: 0, best: 3, runs: [3] });
  });
});

describe("consistency", () => {
  const weeks = [
    { correct: 6, total: 10 },
    { correct: 4, total: 10 },
  ];
  it("stays hidden under 20 tickets", () => expect(consistency(weeks, 19)).toBeNull());
  it("is the stddev of weekly accuracy in points", () =>
    expect(consistency(weeks, 20)).toBeCloseTo(10));
  it("skips thin weeks and needs two", () => {
    expect(consistency([...weeks.slice(0, 1), { correct: 0, total: 4 }], 30)).toBeNull();
  });
  it("stddev of nothing is null", () => expect(stddev([])).toBeNull());
});

describe("foldFacts", () => {
  it("empty input gives empty totals", () => {
    const t = foldFacts(emptyTotals("W"), []);
    expect(t).toEqual(emptyTotals("W"));
    expect(accuracy(t.calls)).toBeNull();
  });

  it("one ticket", () => {
    const t = foldFacts(emptyTotals("W"), [
      fact({ picks: 0b00111, resultMask: 0b00101, payout: 7 }),
    ]);
    expect(t.tickets).toBe(1);
    expect(t.vaults).toBe(1);
    expect(t.calls).toEqual({ correct: 4, total: 5 });
    expect(t.byAsset.BTC).toEqual({ correct: 1, total: 2 }); // legs 1 and 4
    expect(t.byAsset.SOL).toEqual({ correct: 2, total: 2 });
    expect(t.yes).toEqual({ correct: 2, total: 3 });
    expect(t.no).toEqual({ correct: 2, total: 2 });
    expect(t.streak).toEqual({ current: 1, best: 1 });
    expect(t.bestRound).toMatchObject({ round: "r1", score: 4, payout: 7 });
    expect(t.payout).toBe(7);
  });

  it("excludes voided vaults from accuracy", () => {
    const t = foldFacts(emptyTotals("W"), [
      fact(),
      fact({ round: "r2", void: true, resultMask: null, lockTs: 1_796_391_300 }),
    ]);
    expect(t.tickets).toBe(1);
    expect(t.voided).toBe(1);
    expect(t.vaults).toBe(1);
    expect(t.calls.total).toBe(5);
    expect(t.streak.current).toBe(1); // a void doesn't break a streak
  });

  it("counts a vault once, by its best ticket, for vaults and streaks", () => {
    const t = foldFacts(emptyTotals("W"), [
      fact({ picks: 0, resultMask: 0b11111 }), // 0 right
      fact({ picks: 0b11100, resultMask: 0b11111 }), // 3 right
    ]);
    expect(t.vaults).toBe(1);
    expect(t.tickets).toBe(2);
    expect(t.streak).toEqual({ current: 1, best: 1 });
  });

  it("incremental equals full when appended in order, and refuses out-of-order facts", () => {
    const a = fact({ round: "r1", lockTs: 100, picks: 0b11111 });
    const b = fact({ round: "r2", lockTs: 200, picks: 0 });
    const c = fact({ round: "r3", lockTs: 300, picks: 0b11111 });
    const full = foldFacts(emptyTotals("W"), [a, b, c]);
    const step = foldFacts(foldFacts(emptyTotals("W"), [a, b]), [c]);
    expect(step).toEqual(full);
    const early = fact({ round: "r0", lockTs: 50 });
    expect(canAppend(full, [early])).toBe(false);
    expect(canAppend(full, [fact({ round: "r3", lockTs: 300 })])).toBe(false); // late ticket, same vault
    expect(canAppend(full, [fact({ round: "r4", lockTs: 400 })])).toBe(true);
    expect(canAppend(full, [fact({ round: "r0", lockTs: 50, void: true })])).toBe(true);
  });

  it("streak history matches streaks()", () => {
    const fs = [
      fact({ round: "r1", lockTs: 1, picks: 31 }),
      fact({ round: "r2", lockTs: 2, picks: 31 }),
      fact({ round: "r3", lockTs: 3, picks: 0 }),
      fact({ round: "r4", lockTs: 4, picks: 31 }),
    ];
    expect(vaultHits(fs)).toEqual([true, true, false, true]);
    expect(foldFacts(emptyTotals("W"), fs).streak).toEqual({ current: 1, best: 2 });
    expect(foldFacts(emptyTotals("W"), fs).streakRuns).toEqual([2]);
  });
});

describe("insights", () => {
  it("says nothing without enough calls", () => {
    expect(insights(foldFacts(emptyTotals("W"), [fact()]))).toEqual({
      strengths: [],
      improvements: [],
    });
  });
  it("names the best and the weakest asset with numbers", () => {
    // SOL legs 0 and 3 always right, BTC legs 1 and 4 always wrong, pair leg right.
    const fs = Array.from({ length: 6 }, (_, i) =>
      fact({ round: `r${i}`, lockTs: i, picks: 0b01101, resultMask: 0b11111 }),
    );
    const out = insights(foldFacts(emptyTotals("W"), fs));
    expect(out.strengths[0]).toBe("SOL calls: 100%, your best asset.");
    expect(out.improvements[0]).toBe("BTC calls: 0%, 100 points behind your best.");
  });
});

describe("disabled calls", () => {
  it("never count as hits in the best round, accuracy or perfect tickets", () => {
    // Beginner vault: legs 3 and 4 are off. Picks and result agree on the off bits (all zero),
    // which used to read as two free hits. Two of the three active calls are right.
    const t = foldFacts(emptyTotals("W"), [
      fact({ picks: 0b00011, resultMask: 0b00101, disabledMask: 0b11000 }),
    ]);
    expect(t.calls).toEqual({ total: 3, correct: 1 });
    expect(t.bestRound?.score).toBe(1);
    expect(t.perfect).toBe(0);
  });
});
