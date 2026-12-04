import { describe, expect, it } from "vitest";
import type { LiveRound, VaultView } from "../../../packages/shared/src/realtime";
import { makeState, POOL } from "../test/fixtures";
import { overlayLive } from "./live";

function live(roundId: number, tickets: number, over: Partial<LiveRound> = {}): LiveRound {
  const pickCounts = Array(32).fill(0);
  pickCounts[21] = tickets;
  return {
    roundId: String(roundId),
    lockTs: 0,
    endTs: 0,
    status: "open",
    tickets,
    stakes: String(tickets * 5_000_000),
    pickCounts,
    resultMask: null,
    pot: null,
    winners: null,
    ...over,
  };
}

const view = (rounds: LiveRound[], pool = POOL): VaultView => ({
  pool,
  stake: "5000000",
  carry: "0",
  rounds,
  tickets: [],
  watchers: 1,
  chainSyncedAt: null,
});

describe("overlayLive", () => {
  it("raises an open vault's counts to the socket's", () => {
    const st = makeState();
    const out = overlayLive(st, view([live(42, 3)]));
    const r = out.taking.find((t) => t.id === 42)!;
    expect(r.tickets).toBe(3);
    expect(r.stakes).toBe(15_000_000);
    expect(r.pickCounts[21]).toBe(3);
    expect(out.taking.find((t) => t.id === 43)).toBe(st.taking.find((t) => t.id === 43));
  });

  it("never lowers counts the server already has", () => {
    const st = makeState();
    const r42 = st.taking.find((t) => t.id === 42)!;
    r42.tickets = 5;
    r42.pickCounts[3] = 5;
    expect(overlayLive(st, view([live(42, 2)]))).toBe(st);
  });

  it("ignores no snapshot, another pool, and vaults /state doesn't list", () => {
    const st = makeState();
    expect(overlayLive(st, null)).toBe(st);
    expect(overlayLive(st, view([live(42, 3)], "Other1111111111111111111111111111111111111"))).toBe(st);
    expect(overlayLive(st, view([live(99, 3)]))).toBe(st);
  });
});
