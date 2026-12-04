// A small game state for tests: vault 42 open (locks in `lockIn` seconds), 43 after it,
// 41 running, 40 settled with no winner.
import type { GameState, Round } from "../lib/types";

export const POOL = "Poo1111111111111111111111111111111111111111";
export const PROGRAM = "67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n";

export function round(id: number, lock: number, over: Partial<Round> = {}): Round {
  return {
    id,
    lock,
    end: lock + 900,
    state: 0,
    tickets: 0,
    stakes: 0,
    pickCounts: Array(32).fill(0),
    start: [null, null],
    endPrices: [null, null],
    result: null,
    pot: 0,
    winners: 0,
    share: 0,
    paidScore: 0,
    ...over,
  };
}

export function makeState({ now = Date.now() / 1000, lockIn = 300, usdc = 50_000_000, next = true } = {}): GameState {
  const legs = ["SOL ends higher", "BTC ends higher", "SOL beats BTC", "SOL moves more than 0.17%", "BTC moves more than 0.13%"].map(
    (label, i) => ({
      kind: i < 2 ? 0 : i === 2 ? 1 : 2,
      a: i % 2,
      b: 1,
      bps: 17,
      label,
    }),
  );
  return {
    now,
    programId: PROGRAM,
    pool: {
      address: POOL,
      stake: 5_000_000,
      posterCutBps: 1000,
      roundSecs: 900,
      carry: 0,
      roundsWithoutWin: 0,
      valveRounds: 6,
      priceWindowSecs: 60,
      roundsPlayed: 40,
      legs,
    },
    prices: { SOL: null, BTC: null },
    taking: [round(42, now + lockIn), ...(next ? [round(43, now + lockIn + 900)] : [])],
    running: round(41, now - 600, { liveMask: 0b01001 }),
    recent: [round(40, now - 1500, { state: 1, result: 0b10101, pot: 15_000_000 })],
    tickets: [],
    me: { usdc, hasTokenAccount: true },
  };
}
