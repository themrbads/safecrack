import { describe, expect, it } from "vitest";
import { poolProblem } from "./actions";

const MAIN = "Main11111111111111111111111111111111111111";
const BEGINNER = "Beg111111111111111111111111111111111111111";

describe("poolProblem: a ticket goes to the pool whose rounds the player saw", () => {
  it("lets a main-pool buy through, and a special vault buy through", () => {
    expect(poolProblem({ pool: { address: MAIN } as never, assets: undefined }, null, null)).toBeNull();
    expect(poolProblem({ pool: { address: BEGINNER } as never, assets: ["BTC"] }, BEGINNER, BEGINNER)).toBeNull();
  });

  it("refuses when this tab shows the main pool but holds a special vault's state", () => {
    // The bug: leave /modes/:pool, the old state lingers, a click sends the vault's round id to the main pool.
    expect(poolProblem({ pool: { address: BEGINNER } as never, assets: ["BTC"] }, null, null)).toMatch(/still loading/);
  });

  it("refuses when the special vault's state is not the selected vault's yet", () => {
    expect(poolProblem({ pool: { address: MAIN } as never, assets: undefined }, BEGINNER, BEGINNER)).toMatch(/still loading/);
  });

  it("refuses a queued ticket when the player left the vault during Undo", () => {
    expect(poolProblem({ pool: { address: MAIN } as never, assets: undefined }, null, BEGINNER)).toMatch(/switched vaults/);
    expect(poolProblem({ pool: { address: BEGINNER } as never, assets: ["BTC"] }, BEGINNER, null)).toMatch(/switched vaults/);
  });
});
