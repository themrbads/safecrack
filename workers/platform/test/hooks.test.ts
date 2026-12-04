// afterTicketRelayed: the relay tells the vault's live room about a pending ticket, and a broken
// room or an unknown round never throws (it runs in waitUntil after the response).
import { env } from "cloudflare:test";
import { ticketPda } from "@safecrack/shared";
import { generateKeyPairSigner } from "@solana/kit";
import { beforeEach, describe, expect, it } from "vitest";
import { CRYPTO_POOL, PROGRAM_ID } from "../src/lib/game/deployment";
import { afterTicketRelayed, type HookDeps } from "../src/lib/game/hooks";
import { cryptoRoundAddress, type GameState } from "../src/lib/game/reads";

const published: unknown[] = [];
const room = { fail: false };

const deps: HookDeps = {
  reads: () => ({ state: async () => ({ taking: [{ id: 66 }, { id: 67 }] }) as GameState }),
  publish: async (_env, event) => {
    if (room.fail) throw new Error("room down");
    published.push(event);
    return { ok: true, messages: 1 };
  },
};

async function relayed(roundId: number) {
  const owner = (await generateKeyPairSigner()).address;
  const round = await cryptoRoundAddress(roundId);
  const ticket = await ticketPda(PROGRAM_ID, round, owner, 22);
  return { signature: "5ig", owner, pool: CRYPTO_POOL, round, ticket, picks: 22 };
}

beforeEach(() => {
  published.length = 0;
  room.fail = false;
});

describe("afterTicketRelayed", () => {
  it("publishes a pending TicketSubmitted with a deterministic id", async () => {
    const t = await relayed(67);
    await afterTicketRelayed(env, t, deps);
    expect(published).toEqual([
      expect.objectContaining({
        id: "5ig:pending",
        type: "TicketSubmitted",
        version: 1,
        source: "app",
        data: { pool: CRYPTO_POOL, roundId: "67", ticket: t.ticket, owner: t.owner, picks: 22 },
      }),
    ]);
  });

  it("skips a round that isn't taking tickets, and swallows a room failure", async () => {
    await afterTicketRelayed(env, await relayed(12), deps);
    expect(published).toEqual([]);
    room.fail = true;
    await expect(afterTicketRelayed(env, await relayed(67), deps)).resolves.toBeUndefined();
  });
});
