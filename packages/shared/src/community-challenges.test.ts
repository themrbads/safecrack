import { describe, expect, it } from "vitest";
import { CHALLENGE_PRESETS, scoreChallenge, ticketTally, type Tally } from "./community-challenges";
import { leanVisible, isSpectateEmoji, SPECTATE_EMOJI } from "./spectate";

const t = (key: string, rounds: number, correct: number, calls = rounds * 5): Tally => ({
  key,
  rounds,
  correct,
  calls,
});
const many = (n: number, rate: number, rounds = 4, prefix = "p") =>
  Array.from({ length: n }, (_, i) => t(`${prefix}${i}`, rounds, Math.round(rounds * 5 * rate)));
const rules = CHALLENGE_PRESETS.versus;

describe("scoreChallenge golden vectors", () => {
  it("a bigger side does not win by size: both field their best 10", () => {
    const small = many(10, 0.8); // 10 players at 80%
    const big = [...many(10, 0.6, 4, "b"), ...many(990, 0.55, 4, "c")]; // 1,000 players
    const r = scoreChallenge(rules, [
      { side: "a", tallies: small },
      { side: "b", tallies: big },
    ]);
    expect(r.winner).toBe("a");
    expect(r.sides[0]?.score).toBeCloseTo(0.8, 5);
    expect(r.sides[1]?.score).toBeCloseTo(0.6, 5);
    expect(r.sides[1]?.qualifying).toBe(1000);
  });

  it("lazy members do not drag a side down: only the top 10 count", () => {
    const withLazy = [...many(10, 0.7), ...many(500, 0.1, 3, "z")];
    const r = scoreChallenge(rules, [
      { side: "a", tallies: withLazy },
      { side: "b", tallies: many(10, 0.65, 4, "q") },
    ]);
    expect(r.winner).toBe("a");
  });

  it("a player under the minimum rounds does not count", () => {
    const side = [...many(4, 0.5), t("flukey", 2, 10)]; // 100% over only 2 rounds
    const r = scoreChallenge(rules, [{ side: "a", tallies: side }]);
    expect(r.sides[0]?.qualifying).toBe(4);
    expect(r.sides[0]?.ranked).toBe(false); // fewer than 5 qualifying
    expect(r.sides[0]?.score).toBeNull();
  });

  it("a side under 5 qualifying players is unranked and the other side wins", () => {
    const r = scoreChallenge(rules, [
      { side: "a", tallies: many(4, 0.99) },
      { side: "b", tallies: many(5, 0.5, 4, "b") },
    ]);
    expect(r.sides[0]?.rank).toBeNull();
    expect(r.sides[1]?.rank).toBe(1);
    expect(r.winner).toBe("b");
  });

  it("nobody ranked: no winner, no tie", () => {
    const r = scoreChallenge(rules, [
      { side: "a", tallies: many(2, 0.9) },
      { side: "b", tallies: many(1, 0.9) },
    ]);
    expect(r.winner).toBeNull();
    expect(r.tie).toBe(false);
  });

  it("a gap under 0.5 points is settled by more qualifying players", () => {
    const a = many(5, 0.6);
    const b = [...many(5, 0.6, 4, "b"), t("extra", 4, 12)]; // 6 qualifying, same top-10 mean area
    const r = scoreChallenge(rules, [
      { side: "a", tallies: a },
      { side: "b", tallies: b },
    ]);
    expect(Math.abs((r.sides[0]?.score ?? 0) - (r.sides[1]?.score ?? 0))).toBeLessThan(0.005);
    expect(r.winner).toBe("b");
    expect(r.sides.find((s) => s.side === "b")?.rank).toBe(1);
    expect(r.sides.find((s) => s.side === "a")?.rank).toBe(2);
  });

  it("an exact tie is declared a tie", () => {
    const r = scoreChallenge(rules, [
      { side: "a", tallies: many(6, 0.6) },
      { side: "b", tallies: many(6, 0.6, 4, "b") },
    ]);
    expect(r.tie).toBe(true);
    expect(r.winner).toBeNull();
  });

  it("is deterministic regardless of input order", () => {
    const a = many(12, 0.7);
    const b = many(12, 0.55, 4, "b");
    const one = scoreChallenge(rules, [
      { side: "a", tallies: a },
      { side: "b", tallies: b },
    ]);
    const two = scoreChallenge(rules, [
      { side: "b", tallies: [...b].reverse() },
      { side: "a", tallies: [...a].reverse() },
    ]);
    expect(two.winner).toBe(one.winner);
    expect(two.sides.find((s) => s.side === "a")?.score).toBe(one.sides[0]?.score);
  });

  it("a single ladder side is ranked on its own", () => {
    const r = scoreChallenge(CHALLENGE_PRESETS.weekly, [{ side: "a", tallies: many(5, 0.5) }]);
    expect(r.sides[0]?.ranked).toBe(true);
    expect(r.winner).toBe("a");
  });
});

describe("ticketTally", () => {
  const classic = [
    { kind: 0, a: 0 }, // SOL up
    { kind: 0, a: 1 }, // BTC up
    { kind: 1, a: 0, b: 1 }, // SOL beats BTC
    { kind: 2, a: 0 }, // SOL moves
    { kind: 2, a: 1 }, // BTC moves
  ];
  it("counts all five calls without a camp", () => {
    expect(ticketTally(0b11111, 0b11111, classic, 0, null)).toEqual({ correct: 5, calls: 5 });
    expect(ticketTally(0b00000, 0b11111, classic, 0, null)).toEqual({ correct: 0, calls: 5 });
  });
  it("counts only the camp's asset legs", () => {
    // SOL legs: 0 and 3. picks yes on 0 and 3, result yes on 0 only.
    expect(ticketTally(0b01001, 0b00001, classic, 0, "SOL")).toEqual({ correct: 1, calls: 2 });
    // BTC legs: 1 and 4.
    expect(ticketTally(0b00000, 0b00001, classic, 0, "BTC")).toEqual({ correct: 2, calls: 2 });
  });
  it("never counts a leg that is switched off", () => {
    expect(ticketTally(0b11111, 0b11111, classic, 0b10000, null)).toEqual({ correct: 4, calls: 4 });
  });
});

describe("presets and spectate helpers", () => {
  it("tournament is not available yet; the rest are", () => {
    expect(CHALLENGE_PRESETS.tournament.available).toBe(false);
    expect(CHALLENGE_PRESETS.camp.available).toBe(true);
  });
  it("five_vault needs all five rounds", () => {
    expect(CHALLENGE_PRESETS.five_vault.minRounds).toBe(5);
    expect(CHALLENGE_PRESETS.five_vault.maxRounds).toBe(5);
  });
  it("hides the lean below 10 tickets or 3 players", () => {
    expect(leanVisible(9, 5)).toBe(false);
    expect(leanVisible(10, 2)).toBe(false);
    expect(leanVisible(10, 3)).toBe(true);
  });
  it("accepts only the six emoji", () => {
    expect(SPECTATE_EMOJI).toHaveLength(6);
    expect(isSpectateEmoji("🔥")).toBe(true);
    expect(isSpectateEmoji("<script>")).toBe(false);
  });
});
