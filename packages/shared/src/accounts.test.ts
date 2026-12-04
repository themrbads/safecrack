import { type Address, address, getBase64Encoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
// Real devnet accounts shared with the realtime tests, so every decoder is checked against the same bytes.
import fx from "../../../workers/platform/test/fixtures/devnet-accounts.json";
import { decodePool, decodeRound, decodeTicket, labelText } from "./accounts";
import { roundPda, ticketPda, vaultPda } from "./pdas";

const PROGRAM = address(fx.programId);
const POOL = address(fx.pool.address);
const bytes = (s: string) => getBase64Encoder().encode(s);

describe("account decoders", () => {
  it("decodes the live crypto pool", async () => {
    const pool = decodePool(bytes(fx.pool.data));
    const want = fx.pool.decoded;
    expect(pool.carry).toBe(BigInt(want.carry));
    expect(pool.stake).toBe(BigInt(want.stake));
    expect(pool.lastOpened).toBe(BigInt(want.lastOpened));
    expect(pool.lastClosed).toBe(BigInt(want.lastClosed));
    expect(pool.nextRound).toBe(BigInt(want.nextRound));
    expect(pool.roundSecs).toBe(want.roundSecs);
    expect(pool.poolId).toBe(want.poolId);
    expect(pool.creator).toBe(want.creator);
    expect(pool.roundsWithoutWin).toBe(want.roundsWithoutWin);
    expect(pool.legs).toHaveLength(5);
    expect(labelText(pool.legs[0]?.label ?? [])).toBe("SOL ends higher");
    expect(pool.vault).toBe(await vaultPda(PROGRAM, POOL));
  });

  it("decodes rounds, and their PDAs match", async () => {
    for (const r of fx.rounds) {
      const round = decodeRound(bytes(r.data));
      expect(round.pool).toBe(POOL);
      expect(round.id).toBe(BigInt(r.decoded.id));
      expect(round.prev).toBe(BigInt(r.decoded.prev));
      expect(round.lockTs).toBe(BigInt(r.decoded.lockTs));
      expect(round.state).toBe(r.decoded.state);
      expect(round.tickets).toBe(r.decoded.tickets);
      expect(round.pot).toBe(BigInt(r.decoded.pot));
      expect(round.paidScore).toBe(r.decoded.paidScore);
      expect(round.pickCounts).toEqual(r.decoded.pickCounts);
      expect(await roundPda(PROGRAM, POOL, BigInt(r.id))).toBe(r.address);
    }
    for (const p of fx.extraPdas) {
      expect(await roundPda(PROGRAM, POOL, BigInt(p.id))).toBe(p.address);
    }
  });

  it("decodes a ticket, and its PDA matches", async () => {
    const t = decodeTicket(bytes(fx.ticket.data));
    expect(t.round).toBe(fx.ticket.decoded.round);
    expect(t.owner).toBe(fx.ticket.decoded.owner);
    expect(t.picks).toBe(fx.ticket.decoded.picks);
    const pda = await ticketPda(PROGRAM, t.round as Address, t.owner as Address, t.picks);
    expect(pda).toBe(fx.ticket.address);
  });

  it("rejects an account of another type", () => {
    expect(() => decodeRound(bytes(fx.pool.data))).toThrow("not a Round account");
    expect(() => decodeTicket(new Uint8Array(3))).toThrow();
  });
});
