import { describe, expect, it } from "vitest";
import {
  base58Decode,
  base58Encode,
  decodePool,
  decodeRound,
  decodeTicket,
  isOnCurve,
  isPubkey,
  type PdaStore,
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

  it("tells wallets (on the curve) from PDAs (off it)", () => {
    expect(isOnCurve(base58Decode(fx.pool.decoded.creator))).toBe(true);
    for (const r of fx.rounds) expect(isOnCurve(base58Decode(r.address))).toBe(false);
  });

  it("derives a PDA well inside the 10 ms CPU budget, and once per store", async () => {
    // A fresh pool key each run, so nothing is cached in this isolate yet.
    const pool = base58Encode(crypto.getRandomValues(new Uint8Array(32)));
    const saved = new Map<string, string>();
    const store: PdaStore = { get: (k) => saved.get(k), set: (k, a) => saved.set(k, a) };
    const n = 30;
    const t = performance.now();
    for (let i = 0; i < n; i++) await roundPda(pool, BigInt(i), fx.programId, store);
    const perPda = (performance.now() - t) / n;
    // About 0.4 ms here; 2.5 ms leaves room for a slow CI machine. A poll derives at most 6.
    expect(perPda).toBeLessThan(2.5);
    expect(saved.size).toBe(n);
    // A stored address is used as is: no derivation (this one is deliberately fake).
    const key = `${fx.programId}:${pool}:999999`;
    saved.set(key, fx.pool.address);
    expect(await roundPda(pool, 999999n, fx.programId, store)).toBe(fx.pool.address);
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
