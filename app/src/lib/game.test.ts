import { describe, expect, it } from "vitest";
import { makeState, POOL, round } from "../test/fixtures";
import {
  applyPick,
  caughtUp,
  expectAfterBuy,
  nestedWith,
  outcome,
  roundStatus,
  score,
  targetOf,
  toMask,
  withExpected,
  yesShare,
} from "./game";
import type { Draft } from "./types";

const OWNER = "Own1111111111111111111111111111111111111111";

describe("scoring", () => {
  it("turns a draft into a mask and scores it", () => {
    expect(toMask([true, false, true, false, true])).toBe(0b10101);
    expect(score(0b10101, 0b10101)).toBe(5);
    expect(score(0b10101, 0b01010)).toBe(0);
    expect(score(0b11111, 0b11110)).toBe(4);
  });
});

describe("targetOf", () => {
  it("targets the next vault to lock", () => {
    const s = makeState({ now: 1000, lockIn: 300 });
    expect(targetOf(s, 1000)).toEqual({ round: s.taking[0], handoff: null });
  });
  it("hands off to the following vault in the last ten seconds", () => {
    const s = makeState({ now: 1000, lockIn: 9 });
    expect(targetOf(s, 1000)).toEqual({ round: s.taking[1], handoff: s.taking[0] });
  });
  it("keeps the closing vault when there is no next one", () => {
    const s = makeState({ now: 1000, lockIn: 5, next: false });
    expect(targetOf(s, 1000).round?.id).toBe(42);
  });
});

describe("roundStatus", () => {
  it("shows Locking once an open vault is past its lock time", () => {
    const s = makeState({ now: 1000, lockIn: 10 });
    const r = s.taking[0]!;
    expect(roundStatus(r, s, 1000).kind).toBe("open");
    expect(roundStatus(r, s, 1011).kind).toBe("locking");
    expect(roundStatus(s.running!, s).kind).toBe("locked");
    expect(roundStatus(s.recent[0]!, s)).toMatchObject({ kind: "settled", carried: true });
  });
});

describe("yesShare", () => {
  it("is null with too few tickets, then the share that said yes", () => {
    const counts = Array(32).fill(0);
    counts[0b00001] = 3;
    counts[0b00000] = 1;
    const r = round(1, 0, { tickets: 4, pickCounts: counts });
    expect(yesShare(r, 0)).toBe(75);
    expect(yesShare(r, 1)).toBe(0);
    expect(yesShare({ ...r, tickets: 2 }, 0)).toBeNull();
    expect(yesShare({ ...r, tickets: 2 }, 0, 1)).toBe(150);
  });
});

describe("expectations", () => {
  it("shows a confirmed ticket before the server has it, then lets go", () => {
    const s = makeState();
    const e = expectAfterBuy(s, OWNER, { sig: "sig1", roundId: 42, picks: 0b10101 });
    const shown = withExpected(s, [e]);
    expect(shown.taking[0]!.tickets).toBe(1);
    expect(shown.taking[0]!.pickCounts[0b10101]).toBe(1);
    expect(shown.me!.usdc).toBe(45_000_000);
    expect(shown.tickets).toHaveLength(1);
    expect(caughtUp(s, e)).toBe(false);
    expect(caughtUp(shown, e)).toBe(true);
  });
  it("never shows a number going backwards when the server is ahead", () => {
    const s = makeState();
    const e = expectAfterBuy(s, OWNER, { sig: "sig1", roundId: 42, picks: 1 });
    const ahead = { ...s, taking: s.taking.map((r) => ({ ...r, tickets: 9 })) };
    expect(withExpected(ahead, [e]).taking[0]!.tickets).toBe(9);
  });
});

describe("outcome", () => {
  const entry = (roundId: number, picks: number, poster: string | null = null) => ({ pool: POOL, roundId, picks, poster, sig: "s", at: 0 });
  it("knows open, live, lost, won and refunded tickets", () => {
    const s = makeState();
    expect(outcome(entry(42, 1), s).kind).toBe("in");
    expect(outcome(entry(41, 0b01001), s)).toMatchObject({ kind: "live", score: 5 });
    expect(outcome(entry(40, 0b10100), s)).toMatchObject({ kind: "lost", score: 4 });
    const won = { ...s, recent: [round(40, 0, { state: 1, result: 0b10101, winners: 1, paidScore: 5, share: 10_000_000 })] };
    expect(outcome(entry(40, 0b10101, "poster"), won)).toMatchObject({ kind: "won", back: 9_000_000, cut: 1_000_000 });
    const refunded = { ...s, recent: [round(40, 0, { state: 2 })] };
    expect(outcome(entry(40, 1), refunded)).toMatchObject({ kind: "refund", back: 5_000_000 });
    expect(outcome({ ...entry(42, 1), pool: "other" }, s).kind).toBe("old");
  });
});

describe("nested move bands (sol_only, btc_only)", () => {
  const up = { kind: 0, a: 0, bps: 0 };
  const moves = (bps: number, a = 0) => ({ kind: 2, a, bps });
  const single = [up, moves(30), moves(50), moves(80), moves(100)];
  const none: Draft = [null, null, null, null, null];

  it("yes on a bigger band also says yes to the smaller bands, and nothing else", () => {
    expect(applyPick(none, single, 3, true)).toEqual([null, true, true, true, null]);
    expect(applyPick(none, single, 1, true)).toEqual([null, true, null, null, null]);
  });

  it("no on a smaller band also says no to the bigger bands", () => {
    expect(applyPick(none, single, 2, false)).toEqual([null, null, false, false, false]);
    expect(applyPick(none, single, 4, false)).toEqual([null, null, null, null, false]);
  });

  it("can only build tickets that can win: 10 of 32 answers, never a smaller band no and a bigger yes", () => {
    const reachable = new Set<number>();
    const walk = (picks: Draft, calls: number[]) => {
      const i = calls.find((c) => picks[c] === null);
      if (i === undefined) return void reachable.add(toMask(picks));
      for (const v of [true, false]) walk(applyPick(picks, single, i, v), calls);
    };
    walk(none, [0, 1, 2, 3, 4]);
    for (const mask of reachable) {
      const yes = (i: number) => (mask >> i) & 1;
      for (const [small, big] of [
        [1, 2],
        [2, 3],
        [3, 4],
      ] as const)
        expect(yes(big) <= yes(small)).toBe(true);
    }
    expect(reachable.size).toBe(10);
  });

  it("leaves the classic vault alone: SOL and BTC bands are different assets", () => {
    const classic = [up, up, { kind: 1, a: 0, bps: 0 }, moves(17, 0), moves(13, 1)];
    expect(applyPick(none, classic, 3, true)).toEqual([null, null, null, true, null]);
    expect(nestedWith(classic, 3)).toEqual({ smaller: [], bigger: [] });
  });
});
