// Owned by workstream: platform-core. Ticket lists when the RPC refuses getProgramAccounts (free
// Alchemy plan, Helius out of credits): /game/state and the VaultRoom poll read D1 instead.
import { env } from "cloudflare:workers";
import { getBase64Encoder } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CRYPTO_POOL } from "../src/lib/game/deployment";
import { resetTicketScan } from "../src/lib/game/open-tickets";
import { chainReads, resetReadsCache } from "../src/lib/game/reads";
import { PROGRAM_ID, roundPda, rpcChainSource } from "../src/realtime/chain";
import fx from "./fixtures/devnet-accounts.json";
import { account, ctxSlot, mockRpc, randomAddress, randomSignature } from "./helpers";

const poolBytes = new Uint8Array(getBase64Encoder().encode(fx.pool.data));
const REFUSED = {
  code: -32600,
  message: "getProgramAccounts is not available on the Free tier",
};

/** Pool account answers, no live rounds, no token account; getProgramAccounts as given. */
function rpcWith(getProgramAccounts: () => unknown) {
  return mockRpc({
    getAccountInfo: (p) => ({
      ...ctxSlot,
      value: p[0] === CRYPTO_POOL ? account(poolBytes) : null,
    }),
    getMultipleAccounts: (p) => ({ ...ctxSlot, value: (p[0] as string[]).map(() => null) }),
    getProgramAccounts,
  });
}

async function insertTicket(t: { round: string; owner: string; picks: number; claimed?: boolean }) {
  const address = randomAddress();
  await env.DB.prepare(
    `INSERT INTO tickets (address, round, pool, owner, picks, poster, entry_sig, entry_slot, claim_sig)
     VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, 1, ?7)`,
  )
    .bind(
      address,
      t.round,
      CRYPTO_POOL,
      t.owner,
      t.picks,
      randomSignature(),
      t.claimed ? randomSignature() : null,
    )
    .run();
  return address;
}

beforeEach(() => {
  resetReadsCache();
  resetTicketScan();
});
afterEach(() => vi.restoreAllMocks());

describe("game state when the RPC refuses getProgramAccounts", () => {
  it("lists your open tickets from D1, leaving claimed ones out", async () => {
    const owner = randomAddress();
    const round = randomAddress();
    const open = await insertTicket({ round, owner, picks: 0b10101 });
    await insertTicket({ round, owner, picks: 0b00001, claimed: true });
    rpcWith(() => {
      throw REFUSED;
    });

    const s = await chainReads({ RPC_URL: "http://rpc.test", DB: env.DB }).state(owner as never);

    expect(s.me?.openTickets).toEqual([
      { address: open, round, owner, picks: 0b10101, poster: null },
    ]);
  });

  it("skips the scan for a while after a refusal", async () => {
    const owner = randomAddress();
    const calls = rpcWith(() => {
      throw REFUSED;
    });
    const reads = chainReads({ RPC_URL: "http://rpc.test", DB: env.DB });

    await reads.state(owner as never);
    await reads.state(owner as never);

    expect(calls.filter((c) => c.method === "getProgramAccounts")).toHaveLength(1);
  });

  it("keeps the chain's answer when the scan works", async () => {
    const owner = randomAddress();
    await insertTicket({ round: randomAddress(), owner, picks: 1 });
    rpcWith(() => []);

    const s = await chainReads({ RPC_URL: "http://rpc.test", DB: env.DB }).state(owner as never);

    expect(s.me?.openTickets).toEqual([]);
  });

  it("still fails without D1, as before", async () => {
    rpcWith(() => {
      throw REFUSED;
    });

    await expect(
      chainReads({ RPC_URL: "http://rpc.test" }).state(randomAddress() as never),
    ).rejects.toThrow();
  });
});

describe("VaultRoom chain source when the RPC refuses getProgramAccounts", () => {
  it("reads a round's open tickets from D1", async () => {
    const pool = randomAddress();
    const round = await roundPda(pool, 7n, PROGRAM_ID);
    const owner = randomAddress();
    const open = await insertTicket({ round, owner, picks: 3 });
    await insertTicket({ round, owner, picks: 4, claimed: true });
    mockRpc({
      getProgramAccounts: () => {
        throw REFUSED;
      },
    });

    const tickets = await rpcChainSource(
      "http://rpc.test",
      PROGRAM_ID,
      undefined,
      env.DB,
    ).ticketsOfRound(pool, "7");

    expect(tickets).toEqual([{ ticket: open, round, owner, picks: 3 }]);
  });

  it("throws the RPC error when it has no D1", async () => {
    mockRpc({
      getProgramAccounts: () => {
        throw REFUSED;
      },
    });

    await expect(
      rpcChainSource("http://rpc.test", PROGRAM_ID).ticketsOfRound(randomAddress(), "7"),
    ).rejects.toThrow(/Free tier/);
  });
});
