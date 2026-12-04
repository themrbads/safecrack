import { describe, expect, it } from "vitest";
import {
  base58Decode,
  base58Encode,
  decodePool,
  decodeRound,
  decodeTicket,
  isPubkey,
  roundPda,
} from "../src/realtime/chain";
import fx from "./fixtures/devnet-accounts.json";

// Accounts read from devnet with @solana/web3.js + Anchor's coder (see the research note).
const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

describe("chain reader", () => {
  it("base58 round-trips, keeping leading zeros", () => {
    for (const s of [fx.pool.address, fx.programId, "11111111111111111111111111111111"]) {
      expect(base58Encode(base58Decode(s))).toBe(s);
    }
    expect(isPubkey(fx.pool.address)).toBe(true);
    expect(isPubkey("not-a-key")).toBe(false);
    expect(isPubkey("0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl")).toBe(false);
  });

  it("derives round PDAs like web3.js", async () => {
    for (const r of [...fx.extraPdas, ...fx.rounds]) {
      expect(await roundPda(fx.pool.address, BigInt(r.id), fx.programId)).toBe(r.address);
    }
  });

  it("decodes Pool", () => {
    const p = decodePool(b64(fx.pool.data));
    expect(p.carry.toString()).toBe(fx.pool.decoded.carry);
    expect(p.stake.toString()).toBe(fx.pool.decoded.stake);
    expect(p.lastOpened.toString()).toBe(fx.pool.decoded.lastOpened);
    expect(p.lastClosed.toString()).toBe(fx.pool.decoded.lastClosed);
    expect(p.nextRound.toString()).toBe(fx.pool.decoded.nextRound);
  });

  it("decodes Round", () => {
    for (const fr of fx.rounds) {
      const r = decodeRound(b64(fr.data));
      const d = fr.decoded;
      expect(r.id.toString()).toBe(d.id);
      expect(r.prev.toString()).toBe(d.prev);
      expect(String(r.lockTs)).toBe(d.lockTs);
      expect(String(r.endTs)).toBe(d.endTs);
      expect(r.state).toBe(d.state);
      expect(r.hasResult).toBe(d.hasResult);
      expect(r.resultMask).toBe(d.resultMask);
      expect(r.pickCounts).toEqual(d.pickCounts);
      expect(r.tickets).toBe(d.tickets);
      expect(r.stakes.toString()).toBe(d.stakes);
      expect(r.pot.toString()).toBe(d.pot);
      expect(r.winners).toBe(d.winners);
    }
  });

  it("decodes Ticket and rejects the wrong account type", () => {
    const t = decodeTicket(fx.ticket.address, b64(fx.ticket.data));
    expect(t).toEqual({ ticket: fx.ticket.address, ...fx.ticket.decoded });
    expect(() => decodeRound(b64(fx.pool.data))).toThrow(/not a Round/);
  });
});
