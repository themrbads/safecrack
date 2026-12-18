import { describe, expect, it } from "vitest";
import {
  displayScore,
  duelOutcome,
  duelScore,
  isRivalry,
  NOT_LINKED,
  SHARE_TOKEN_PATTERN,
  stakeUnits,
} from "./challenges";

// The same cases as programs/safecrack/src/math.rs `duel_scores_and_payouts` and
// programs/safecrack/tests/duel.rs. The result mask there is 0b11101.
const MASK = 0b11101;

describe("duelScore (mirrors math::duel_score)", () => {
  it("is -1 for an unlinked side and calls right otherwise", () => {
    expect(duelScore(NOT_LINKED, 0)).toBe(-1);
    expect(duelScore(0b00000, 0b00011)).toBe(3);
    expect(duelScore(MASK, MASK)).toBe(5);
    expect(duelScore(0b00010, MASK)).toBe(0);
  });
});

describe("duelOutcome (mirrors settle_duel)", () => {
  it("more calls right wins (more_calls_right_takes_both_stakes)", () => {
    const o = duelOutcome({ challengerPicks: MASK, opponentPicks: 0, mask: MASK });
    expect(o).toEqual({ challengerScore: 5, opponentScore: 1, winner: "challenger", refund: null });
  });
  it("the opponent wins when the challenger has fewer (opponent_wins_when_challenger_has_fewer)", () => {
    const o = duelOutcome({ challengerPicks: 0b00010, opponentPicks: 0b11100, mask: MASK });
    expect(o).toMatchObject({ challengerScore: 0, opponentScore: 4, winner: "opponent" });
  });
  it("a tie refunds both (tie_refunds_both)", () => {
    const o = duelOutcome({ challengerPicks: 0b11100, opponentPicks: 0b11001, mask: MASK });
    expect(o).toEqual({ challengerScore: 4, opponentScore: 4, winner: "refund", refund: "tie" });
  });
  it("an unlinked side refunds both and keeps the other side's score (an_unlinked_side_refunds_both)", () => {
    const o = duelOutcome({ challengerPicks: MASK, opponentPicks: NOT_LINKED, mask: MASK });
    expect(o).toEqual({
      challengerScore: 5,
      opponentScore: -1,
      winner: "refund",
      refund: "unlinked",
    });
    const both = duelOutcome({
      challengerPicks: NOT_LINKED,
      opponentPicks: NOT_LINKED,
      mask: MASK,
    });
    expect(both).toMatchObject({ challengerScore: -1, opponentScore: -1, refund: "unlinked" });
  });
  it("a voided round reports 0 and 0 and refunds (voided_round_refunds_both)", () => {
    const o = duelOutcome({ challengerPicks: MASK, opponentPicks: 0, mask: null });
    expect(o).toEqual({ challengerScore: 0, opponentScore: 0, winner: "refund", refund: "void" });
  });
});

describe("display helpers", () => {
  it("takes switched-off calls out of a beginner vault score", () => {
    expect(displayScore(5, 0)).toEqual({ right: 5, of: 5 });
    expect(displayScore(5, 0b00011)).toEqual({ right: 3, of: 3 });
    expect(displayScore(-1, 0)).toEqual({ right: 0, of: 0 });
  });
  it("converts whole tokens to 6-decimal base units", () => {
    expect(stakeUnits(10)).toBe(10_000_000n);
  });
  it("rivalry needs 3 settled duels and a record within 2 wins", () => {
    expect(isRivalry({ winsA: 2, winsB: 1, settled: 3 })).toBe(true);
    expect(isRivalry({ winsA: 2, winsB: 0, settled: 2 })).toBe(false);
    expect(isRivalry({ winsA: 5, winsB: 1, settled: 6 })).toBe(false);
  });
  it("share tokens are 12 characters without look-alikes", () => {
    expect(SHARE_TOKEN_PATTERN.test("abcdefghjkmn")).toBe(true);
    expect(SHARE_TOKEN_PATTERN.test("abcdefghjkmo")).toBe(false);
    expect(SHARE_TOKEN_PATTERN.test("short")).toBe(false);
  });
});
