// Owned by workstream: vault-modes. deployments/devnet.json is read by the crank (Railway) and, at
// import time, by every Worker route. A typo in it must fail CI, not crash production (ADR 0012 D).
import { address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  CRYPTO_POOL,
  deployment,
  GAME_POOLS,
  liveModePools,
  modesOn,
  poolServed,
} from "../src/lib/game/deployment";
import { MAX_LIVE_POOLS } from "../src/modes/registry";
import { randomAddress } from "./helpers";

const d = deployment as typeof deployment & {
  modePools?: { mode: string; address: string; vault: string; poolId: number; status: string }[];
  retiredPools?: { address: string; vault: string }[];
};
const modePools = d.modePools ?? [];

describe("deployments/devnet.json", () => {
  it("has valid addresses everywhere", () => {
    const all = [
      d.programId,
      d.ops,
      d.resolver,
      d.mint,
      d.cryptoPool.address,
      d.cryptoPool.vault,
      d.sportsPool.address,
      d.sportsPool.vault,
      ...(d.retiredPools ?? []).flatMap((p) => [p.address, p.vault]),
      ...modePools.flatMap((p) => [p.address, p.vault]),
    ];
    for (const a of all) expect(() => address(a), a).not.toThrow();
  });

  it("lists no pool address twice, and the classic pool is first in what the API serves", () => {
    const pools = [
      d.cryptoPool.address,
      d.sportsPool.address,
      ...(d.retiredPools ?? []).map((p) => p.address),
      ...modePools.map((p) => p.address),
    ];
    expect(new Set(pools).size).toBe(pools.length);
    const vaults = [d.cryptoPool.vault, ...modePools.map((p) => p.vault)];
    expect(new Set(vaults).size).toBe(vaults.length);
    expect([...GAME_POOLS.keys()][0]).toBe(CRYPTO_POOL);
  });

  it("gives every mode pool a known status and mode, and never more than the live cap", () => {
    for (const p of modePools) {
      expect(["draft", "live", "ended"], p.address).toContain(p.status);
      expect(p.mode, p.address).toMatch(/^[a-z_]+$/);
      expect(Number.isInteger(p.poolId), p.address).toBe(true);
    }
    expect(modePools.filter((p) => p.status === "live").length).toBeLessThanOrEqual(MAX_LIVE_POOLS);
  });
});

describe("liveModePools", () => {
  const entry = (status = "live") => ({
    mode: "beginner",
    address: randomAddress(),
    vault: randomAddress(),
    status,
  });

  it("keeps live entries only", () => {
    const [live, draft, ended] = [entry(), entry("draft"), entry("ended")];
    expect(liveModePools([draft, live, ended], [], () => {})).toEqual([live]);
  });

  it("skips a malformed entry and says so, instead of throwing at import", () => {
    const good = entry();
    const warnings: string[] = [];
    const out = liveModePools(
      [{ ...entry(), address: "not-a-key" }, { ...entry(), vault: undefined }, null, "oops", good],
      [],
      (m) => warnings.push(m),
    );
    expect(out).toEqual([good]);
    expect(warnings).toHaveLength(4);
    expect(liveModePools("nope", [], () => {})).toEqual([]);
  });

  it("skips an address that is listed twice or is already a classic pool", () => {
    const a = entry();
    const warnings: string[] = [];
    expect(liveModePools([a, { ...a }], [], (m) => warnings.push(m))).toEqual([a]);
    expect(liveModePools([entry()], [CRYPTO_POOL as string], () => {})).toHaveLength(1);
    const clash = { ...entry(), address: CRYPTO_POOL as string };
    expect(liveModePools([clash], [CRYPTO_POOL as string], (m) => warnings.push(m))).toEqual([]);
    expect(warnings).toHaveLength(2);
  });

  it("serves at most the live cap", () => {
    const warnings: string[] = [];
    const out = liveModePools(
      Array.from({ length: MAX_LIVE_POOLS + 2 }, () => entry()),
      [],
      (m) => warnings.push(m),
    );
    expect(out).toHaveLength(MAX_LIVE_POOLS);
    expect(warnings).toHaveLength(2);
  });
});

describe("poolServed", () => {
  it("serves the main pool always and mode pools only while the flag is on", () => {
    expect(poolServed(CRYPTO_POOL, false)).toBe(true);
    expect(poolServed(randomAddress(), true)).toBe(false);
    expect(modesOn({ FEATURE_MODES: "on" })).toBe(true);
    expect(modesOn({})).toBe(false);
  });
});
