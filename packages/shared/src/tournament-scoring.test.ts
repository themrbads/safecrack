import { describe, expect, it } from "vitest";
import {
  canonicalRules,
  DEFAULT_RULES,
  type ScoreInput,
  type ScoreRound,
  type ScoreTicket,
  type ScoringRules,
  roundBests,
  scoreTournament,
  splitPrizes,
  ticketCorrect,
} from "./tournament-scoring";

const rules: ScoringRules = { ...DEFAULT_RULES, perfectBonus: 3, minRounds: 1 };

const round = (
  address: string,
  lockTs: number,
  resultMask: number,
  extra: Partial<ScoreRound> = {},
): ScoreRound => ({
  address,
  lockTs,
  resultMask,
  offMask: 0,
  settled: true,
  ...extra,
});
let n = 0;
const ticket = (
  wallet: string,
  r: string,
  picks: number,
  at: number,
  extra: Partial<ScoreTicket> = {},
): ScoreTicket => ({
  address: `t${++n}`,
  wallet,
  round: r,
  picks,
  at,
  slot: at * 2,
  tail: false,
  ...extra,
});
const input = (over: Partial<ScoreInput>): ScoreInput => ({
  window: { start: 1000, end: 5000 },
  entrants: [],
  rounds: [],
  tickets: [],
  ...over,
});
const reg = (...w: string[]) => w.map((wallet) => ({ wallet, registeredAt: 0 }));

describe("ticketCorrect", () => {
  it("counts calls that are on", () => {
    expect(ticketCorrect(0b11111, 0b11111, 0)).toEqual({ correct: 5, active: 5 });
    expect(ticketCorrect(0b11110, 0b11111, 0)).toEqual({ correct: 4, active: 5 });
    expect(ticketCorrect(0b00000, 0b11111, 0)).toEqual({ correct: 0, active: 5 });
  });
  it("ignores calls switched off", () => {
    // calls 3 and 4 off: a ticket is perfect with three right
    expect(ticketCorrect(0b00111, 0b00111, 0b11000)).toEqual({ correct: 3, active: 3 });
    expect(ticketCorrect(0b00011, 0b00111, 0b11000)).toEqual({ correct: 2, active: 3 });
  });
});

describe("scoreTournament golden vectors", () => {
  it("adds the best ticket of each round plus the perfect bonus", () => {
    const rounds = [round("r1", 1100, 0b11111), round("r2", 1200, 0b10101)];
    const tickets = [
      ticket("A", "r1", 0b11110, 1050), // 4
      ticket("A", "r1", 0b11111, 1060), // 5 + 3 = 8: this one counts
      ticket("A", "r2", 0b10101, 1150), // 5 + 3 = 8
      ticket("B", "r1", 0b11100, 1050), // 3
    ];
    const rows = scoreTournament(rules, input({ entrants: reg("A", "B"), rounds, tickets }));
    expect(rows).toEqual([
      { wallet: "A", rank: 1, points: 16, rounds: 2, perfect: 2, lastAt: 1150, qualified: true },
      { wallet: "B", rank: 2, points: 3, rounds: 1, perfect: 0, lastAt: 1050, qualified: true },
    ]);
  });

  it("is the same whatever order the input arrives in", () => {
    const rounds = [round("r1", 1100, 0b11111), round("r2", 1200, 0b10101), round("r3", 1300, 0)];
    const tickets = [
      ticket("A", "r1", 0b11110, 1050),
      ticket("B", "r1", 0b11110, 1040),
      ticket("A", "r2", 0b10100, 1150),
      ticket("B", "r3", 0b00000, 1250),
      ticket("C", "r3", 0b00001, 1250),
    ];
    const entrants = reg("A", "B", "C");
    const a = scoreTournament(rules, input({ entrants, rounds, tickets }));
    const b = scoreTournament(
      rules,
      input({
        entrants: [...entrants].reverse(),
        rounds: [...rounds].reverse(),
        tickets: [...tickets].reverse(),
      }),
    );
    expect(b).toEqual(a);
  });
});

describe("which tickets count", () => {
  const base = { rounds: [round("r1", 1100, 0b11111)] };
  it("skips rounds outside the window, open or void", () => {
    const rounds = [
      round("early", 900, 0b11111),
      round("late", 5000, 0b11111),
      round("open", 1200, 0b11111, { settled: false }),
      round("ok", 1300, 0b11111),
    ];
    const tickets = ["early", "late", "open", "ok"].map((r) => ticket("A", r, 0b11111, 800));
    const rows = scoreTournament(rules, input({ entrants: reg("A"), rounds, tickets }));
    expect(rows[0]?.rounds).toBe(1);
    expect(rows[0]?.points).toBe(8);
  });
  it("skips tickets from before the wallet registered", () => {
    const entrants = [{ wallet: "A", registeredAt: 1070 }];
    const tickets = [ticket("A", "r1", 0b11111, 1060), ticket("A", "r1", 0b11100, 1080)];
    const rows = scoreTournament(rules, input({ entrants, ...base, tickets }));
    expect(rows[0]?.points).toBe(3);
  });
  it("skips wallets that never registered", () => {
    const rows = scoreTournament(
      rules,
      input({ entrants: reg("A"), ...base, tickets: [ticket("Z", "r1", 0b11111, 1050)] }),
    );
    expect(rows.map((r) => r.wallet)).toEqual(["A"]);
    expect(rows[0]?.qualified).toBe(false);
  });
  it("zeroes flagged tickets and, if the rule says so, tails", () => {
    const tickets = [
      ticket("A", "r1", 0b11111, 1050, { zeroed: true }),
      ticket("B", "r1", 0b11111, 1050, { tail: true }),
    ];
    const count = scoreTournament(rules, input({ entrants: reg("A", "B"), ...base, tickets }));
    expect(count.find((r) => r.wallet === "B")?.points).toBe(8);
    expect(count.find((r) => r.wallet === "A")?.points).toBe(0);
    const none = scoreTournament(
      { ...rules, tails: "none" },
      input({ entrants: reg("A", "B"), ...base, tickets }),
    );
    expect(none.find((r) => r.wallet === "B")?.points).toBe(0);
  });
  it("scores a ticket that landed on the last second before the lock, not after", () => {
    const tickets = [ticket("A", "r1", 0b11111, 1099), ticket("A", "r1", 0b11111, 1100)];
    expect(roundBests(rules, input({ entrants: reg("A"), ...base, tickets }))).toHaveLength(1);
  });
  it("breaks a tie between two equal tickets in a round by the earlier one", () => {
    const early = ticket("A", "r1", 0b11110, 1010);
    const late = ticket("A", "r1", 0b11101, 1090);
    const [best] = roundBests(
      rules,
      input({ entrants: reg("A"), ...base, tickets: [late, early] }),
    );
    expect(best?.ticket).toBe(early.address);
  });
});

describe("ranking and tie-breaks", () => {
  const rounds = [round("r1", 1100, 0b11111), round("r2", 1200, 0b11111)];
  it("earlier last scoring ticket wins a points tie", () => {
    const tickets = [
      ticket("A", "r1", 0b11100, 1050),
      ticket("A", "r2", 0b11100, 1190), // last at 1190
      ticket("B", "r1", 0b11100, 1050),
      ticket("B", "r2", 0b11100, 1150), // last at 1150: ahead
    ];
    const rows = scoreTournament(rules, input({ entrants: reg("A", "B"), rounds, tickets }));
    expect(rows.map((r) => [r.wallet, r.rank])).toEqual([
      ["B", 1],
      ["A", 2],
    ]);
  });
  it("wallets equal on points, last ticket time and rounds share a rank", () => {
    const tied = [
      ticket("A", "r2", 0b11111, 1090), // 8, one round
      ticket("B", "r1", 0b11111, 1090), // 8, one round, same time
    ];
    const rows = scoreTournament(rules, input({ entrants: reg("A", "B"), rounds, tickets: tied }));
    expect(rows.map((r) => r.rank)).toEqual([1, 1]);
  });
  it("more rounds wins when points and last ticket time are equal", () => {
    const split = [
      ticket("A", "r1", 0b11111, 1090), // 8
      ticket("B", "r1", 0b11110, 1090), // 4
      ticket("B", "r2", 0b11110, 1090), // 4
    ];
    const rows = scoreTournament(rules, input({ entrants: reg("A", "B"), rounds, tickets: split }));
    expect(rows.map((r) => [r.wallet, r.points, r.rank])).toEqual([
      ["B", 8, 1],
      ["A", 8, 2],
    ]);
  });
  it("ranks 1, 2, 2, 4 and leaves wallets under minRounds unranked", () => {
    const tk = [
      ticket("A", "r1", 0b11111, 1050),
      ticket("A", "r2", 0b11111, 1150),
      ticket("B", "r1", 0b11100, 1050),
      ticket("B", "r2", 0b11100, 1050),
      ticket("C", "r1", 0b11100, 1050),
      ticket("C", "r2", 0b11100, 1050),
      ticket("D", "r1", 0b11100, 1060),
      ticket("D", "r2", 0b11000, 1060),
      ticket("E", "r1", 0b11111, 1050),
    ];
    const rows = scoreTournament(
      { ...rules, minRounds: 2 },
      input({ entrants: reg("A", "B", "C", "D", "E"), rounds, tickets: tk }),
    );
    expect(rows.map((r) => [r.wallet, r.rank])).toEqual([
      ["A", 1],
      ["B", 2],
      ["C", 2],
      ["D", 4],
      ["E", 0],
    ]);
  });
  it("bestRounds keeps only each wallet's best N rounds", () => {
    const rs = [round("r1", 1100, 0b11111), round("r2", 1200, 0b11111), round("r3", 1300, 0b11111)];
    const tk = [
      ticket("A", "r1", 0b11111, 1050), // 8
      ticket("A", "r2", 0b11110, 1150), // 4
      ticket("A", "r3", 0b11100, 1250), // 3
    ];
    const rows = scoreTournament(
      { ...rules, bestRounds: 2 },
      input({ entrants: reg("A"), rounds: rs, tickets: tk }),
    );
    expect(rows[0]).toMatchObject({ points: 12, rounds: 3, lastAt: 1150 });
  });
});

describe("splitPrizes", () => {
  const rows = (ranks: number[]) =>
    ranks.map((rank, i) => ({
      wallet: `w${i}`,
      rank,
      points: 10 - i,
      rounds: 1,
      perfect: 0,
      lastAt: 1,
      qualified: true,
    }));
  const shares = [5000, 3000, 2000];
  it("pays by rank", () => {
    expect(splitPrizes(rows([1, 2, 3, 4]), 100n, shares)).toEqual([
      ["w0", 50n],
      ["w1", 30n],
      ["w2", 20n],
    ]);
  });
  it("splits tied places and never pays out more than the pot", () => {
    const paid = splitPrizes(rows([1, 2, 2, 4]), 103n, shares);
    // 1st: 5000 bps of 103 = 51. Places 2 and 3 share 5000 bps = 51: 25 each, the odd unit to the first.
    expect(paid).toEqual([
      ["w0", 51n],
      ["w1", 26n],
      ["w2", 25n],
    ]);
    expect(paid.reduce((s, [, a]) => s + a, 0n) <= 103n).toBe(true);
  });
  it("pays a three-way tie for first the whole top-three pool", () => {
    const paid = splitPrizes(rows([1, 1, 1]), 100n, shares);
    expect(paid.map(([, a]) => a)).toEqual([34n, 33n, 33n]);
  });
  it("never pays a wallet with nothing", () => {
    expect(splitPrizes(rows([1]), 1n, [1])).toEqual([]);
  });
});

describe("canonicalRules", () => {
  it("is stable and changes with every field", () => {
    expect(canonicalRules(DEFAULT_RULES)).toBe('[1,1,3,"count",null,1]');
    expect(canonicalRules({ ...DEFAULT_RULES, tails: "none" })).not.toBe(
      canonicalRules(DEFAULT_RULES),
    );
  });
});
