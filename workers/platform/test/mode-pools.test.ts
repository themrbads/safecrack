// Owned by workstream: vault-modes. The game API serving a mode vault's pool next to the main
// pool: reads use the pool's own rounds and feed order, and only listed pools are served.
import { decodePool, roundPda } from "@safecrack/shared";
import { type Address, getBase58Encoder, getBase64Encoder } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CRYPTO_POOL, GAME_POOLS, PROGRAM_ID, PYTH } from "../src/lib/game/deployment";
import { chainReads, resetReadsCache } from "../src/lib/game/reads";
import fx from "./fixtures/devnet-accounts.json";
import { account, api, ctxSlot, errorOf, mockRpc, randomAddress } from "./helpers";

const bytes = (s: string) => new Uint8Array(getBase64Encoder().encode(s));
const N_FEEDS = 8 + 120; // discriminator + Pool fields before n_feeds
const FEED_ACCOUNTS = N_FEEDS + 1 + 64;

/** The real main-pool bytes turned into a BTC-only vault: one feed, BTC. */
function btcOnlyPool() {
  const d = bytes(fx.pool.data);
  d[N_FEEDS] = 1;
  d.set(getBase58Encoder().encode(PYTH.BTC), FEED_ACCOUNTS);
  return d;
}

function pythBytes(price: number) {
  const d = new Uint8Array(134);
  const v = new DataView(d.buffer);
  v.setBigInt64(73, BigInt(price * 1e8), true);
  v.setInt32(89, -8, true);
  v.setBigInt64(93, BigInt(Math.floor(Date.now() / 1000)), true);
  return d;
}

beforeEach(() => resetReadsCache());
afterEach(() => vi.restoreAllMocks());

describe("game state for a mode pool", () => {
  it("reads the mode pool's own rounds and names its single feed", async () => {
    const mode = randomAddress() as Address;
    const pool = btcOnlyPool();
    expect(decodePool(pool).nFeeds).toBe(1);
    const accounts: Record<string, Uint8Array> = {
      [mode]: pool,
      [PYTH.SOL]: pythBytes(200),
      [PYTH.BTC]: pythBytes(90_000),
    };
    const asked: string[] = [];
    mockRpc({
      getAccountInfo: (p) => {
        const d = accounts[p[0] as string];
        return { ...ctxSlot, value: d ? account(d) : null };
      },
      getMultipleAccounts: (p) => {
        asked.push(...(p[0] as string[]));
        return {
          ...ctxSlot,
          value: (p[0] as string[]).map((a) => (accounts[a] ? account(accounts[a]) : null)),
        };
      },
      getProgramAccounts: () => [],
    });
    const s = await chainReads({ RPC_URL: "http://rpc.test" }).state(undefined, mode);
    expect(s.pool.address).toBe(mode);
    expect(s.assets).toEqual(["BTC"]);
    // Round PDAs are the mode pool's, never the main pool's.
    const decoded = decodePool(pool);
    const top = Number(decoded.lastClosed);
    expect(asked).toContain(await roundPda(PROGRAM_ID, mode, top));
    expect(asked).not.toContain(await roundPda(PROGRAM_ID, CRYPTO_POOL, top));
  });

  it("keeps the main pool's state shape (no assets field)", async () => {
    mockRpc({
      getAccountInfo: () => ({ ...ctxSlot, value: account(bytes(fx.pool.data)) }),
      getMultipleAccounts: (p) => ({ ...ctxSlot, value: (p[0] as string[]).map(() => null) }),
      getProgramAccounts: () => [],
    });
    const s = await chainReads({ RPC_URL: "http://rpc.test" }).state();
    expect(s.pool.address).toBe(CRYPTO_POOL);
    expect(s.assets).toBeUndefined();
  });
});

describe("game routes refuse pools that aren't live", () => {
  it("serves only the main pool while no mode pool is live in deployments", () => {
    expect([...GAME_POOLS.keys()]).toEqual([CRYPTO_POOL]);
  });

  it("404s /state and /prepare for an unknown pool", async () => {
    const pool = randomAddress();
    const state = await api(`/api/v1/game/state?pool=${pool}`);
    expect(state.status).toBe(404);
    expect((await errorOf(state)).message).toMatch(/No such vault/);
    const prep = await api("/api/v1/game/prepare", {
      body: { pool, owner: randomAddress(), roundId: 1, picks: 0 },
    });
    expect(prep.status).toBe(404);
  });
});
