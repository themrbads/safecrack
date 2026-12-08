// Call markets keeper (ADR 0038): pure rules, and idempotency with a fake pm-AMM client.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  awaitingLpClaim,
  awaitingResolution,
  callMarketId,
  callMarketName,
  callsToList,
  emptyState,
  resolutionFor,
  shouldOpen,
  solTopUp,
} from "./pmamm-lib.mjs";

// The keeper writes its state file on every step: keep it in a throwaway folder.
process.env.PMAMM_STATE = join(mkdtempSync(join(tmpdir(), "pmamm-")), "state.json");
const { openMarkets, resolveMarkets } = await import("./pmamm-keeper.mjs");

test("market ids are unique per pool, vault and call, and refuse bad input", () => {
  assert.equal(callMarketId(2, 440, 0), 0x5afec000_00000000n + (2n << 32n) + 440n * 8n);
  assert.notEqual(callMarketId(2, 440, 4), callMarketId(2, 441, 0));
  assert.notEqual(callMarketId(1, 440, 0), callMarketId(2, 440, 0));
  assert.throws(() => callMarketId(2, 440, 5));
  assert.throws(() => callMarketId(2, -1, 0));
  assert.ok(callMarketId(255, 2 ** 29 - 1, 4) < 2n ** 64n);
});

test("names fit the program's 64 bytes", () => {
  assert.equal(callMarketName(440, "SOL ends higher"), "Safecrack vault 440 · SOL ends higher");
  assert.ok(Buffer.byteLength(callMarketName(440, "x".repeat(80))) <= 64);
});

test("only live calls get markets, and only vaults far enough from their end", () => {
  const legs = [{ kind: 0 }, { kind: 3 }, { kind: 1 }, { kind: 2 }, { kind: 2 }];
  assert.deepEqual(callsToList(legs, 5), [0, 2, 3, 4]);
  assert.deepEqual(callsToList(legs, 2), [0, 2]);
  const round = { id: 440, state: 0, end: 10_000 };
  assert.equal(shouldOpen(round, 10_000 - 400, 4), true);
  assert.equal(shouldOpen(round, 10_000 - 300, 4), false); // under the pm-AMM's 300 s minimum
  assert.equal(shouldOpen({ ...round, id: 441 }, 0, 4), false);
  assert.equal(shouldOpen({ ...round, state: 1 }, 0, 1), false);
});

test("a call resolves from its bit of the settled result; a cancelled vault resolves NO", () => {
  assert.equal(resolutionFor({ state: 1, result: 0b10110 }, 1), "yes");
  assert.equal(resolutionFor({ state: 1, result: 0b10110 }, 0), "no");
  assert.equal(resolutionFor({ state: 0, result: null }, 0), null);
  assert.equal(resolutionFor({ state: 1, result: null }, 0), null);
  assert.equal(resolutionFor({ state: 2, result: null }, 3), "no");
  assert.equal(resolutionFor(null, 0), null);
});

test("SOL top-ups never pass the cap", () => {
  const sol = 1e9;
  assert.equal(solTopUp({ balance: 0.2 * sol, funded: 0, want: 0.3 * sol, floor: 0.15 * sol, cap: 0.5 * sol }), 0);
  assert.equal(solTopUp({ balance: 0.1 * sol, funded: 0, want: 0.3 * sol, floor: 0.15 * sol, cap: 0.5 * sol }), 0.2 * sol);
  assert.equal(solTopUp({ balance: 0.1 * sol, funded: 0.45 * sol, want: 0.3 * sol, floor: 0.15 * sol, cap: 0.5 * sol }), 0.05 * sol);
  assert.equal(solTopUp({ balance: 0, funded: 0.5 * sol, want: 0.3 * sol, floor: 0.15 * sol, cap: 0.5 * sol }), 0);
});

// A fake pm-AMM client: markets live in a Map keyed by address, every send is counted.
const require = createRequire(import.meta.url);
const { Keypair, PublicKey } = require("@solana/web3.js");
const keeper = Keypair.generate().publicKey;
const key = (s) => new PublicKey(createHash("sha256").update(s).digest());
function fakeClient({ existing = [], failSend = false } = {}) {
  const markets = new Map(existing.map((id) => [key(`m${id}`).toBase58(), { resolved: false, winningSide: 0 }]));
  const sent = [];
  return {
    sent,
    markets,
    collateralMint: key("mint"),
    walletPubkey: () => keeper,
    marketPda: (id) => key(`m${id.toString()}`),
    fetchMarket: async (pk) => markets.get(pk.toBase58()) ?? null,
    connection: {
      getTokenAccountBalance: async () => ({ value: { amount: "1000000000" } }),
      getBalance: async () => 1e9,
    },
    ix: {
      initializeMarket: async (a) => ({ kind: "init", id: a.marketId }),
      depositLiquidity: async () => ({ kind: "deposit" }),
    },
    sendIxs: async (ixs) => {
      if (failSend) throw new Error("429 Too Many Requests");
      const init = ixs.find((i) => i.kind === "init");
      markets.set(key(`m${init.id.toString()}`).toBase58(), { resolved: false, winningSide: 0 });
      sent.push(init.id);
      return `sig${sent.length}`;
    },
    send: {
      resolveMarket: async (pk, side) => {
        sent.push(`resolve ${pk.toBase58()} ${side}`);
        markets.get(pk.toBase58()).resolved = true;
        return "rsig";
      },
    },
  };
}

const game = (now) => ({
  pool: { address: "pool", legs: [0, 1, 2, 3, 4].map((i) => ({ kind: 0, label: `Call ${i}` })) },
  taking: [
    { id: 440, state: 0, end: now + 1800 },
    { id: 441, state: 0, end: now + 2700 },
  ],
});

test("opening is idempotent: a restart with a fresh state file finds the markets on chain", async () => {
  const now = Math.floor(Date.now() / 1000);
  const client = fakeClient();
  await openMarkets(client, emptyState(), game(now), 2);
  assert.equal(client.sent.length, 5); // vault 440 only (every 4th vault)
  const again = fakeClient({ existing: client.sent });
  const state = emptyState();
  await openMarkets(again, state, game(now), 2);
  assert.equal(again.sent.length, 0); // nothing created twice
  assert.equal(Object.values(state.markets).filter((m) => m.created?.found).length, 5);
  await openMarkets(client, state, game(now), 2);
  assert.equal(client.sent.length, 5); // and the state file alone also stops a second create
});

test("an RPC failure leaves the market unrecorded, so the next tick tries again", async () => {
  const now = Math.floor(Date.now() / 1000);
  const state = emptyState();
  await assert.rejects(openMarkets(fakeClient({ failSend: true }), state, game(now), 2), /429/);
  assert.equal(Object.values(state.markets).filter((m) => m.created).length, 0);
  const ok = fakeClient();
  await openMarkets(ok, state, game(now), 2);
  assert.equal(ok.sent.length, 5);
});

test("resolution waits for the vault to settle, then resolves each call once", async () => {
  const now = Math.floor(Date.now() / 1000);
  const client = fakeClient();
  const state = emptyState();
  await openMarkets(client, state, { ...game(now), taking: [{ id: 440, state: 0, end: now + 400 }] }, 2);
  for (const m of Object.values(state.markets)) m.end = now - 1; // the vault has ended
  let round = { state: 0, hasResult: false, resultMask: 0 };
  const program = { account: { round: { fetchNullable: async () => round } } };
  const poolKey = { toBuffer: () => Buffer.alloc(32) };
  await resolveMarkets(client, state, program, poolKey);
  assert.equal(awaitingResolution(state, now).length, 5); // still open: nothing resolved
  round = { state: 1, hasResult: true, resultMask: 0b00101 };
  await resolveMarkets(client, state, program, poolKey);
  const sides = Object.values(state.markets).map((m) => m.side);
  assert.deepEqual(sides, ["yes", "no", "yes", "no", "no"]);
  assert.equal(awaitingResolution(state, now).length, 0);
  assert.equal(awaitingLpClaim(state).length, 5);
  const resolves = client.sent.filter((s) => String(s).startsWith("resolve")).length;
  await resolveMarkets(client, state, program, poolKey);
  assert.equal(client.sent.filter((s) => String(s).startsWith("resolve")).length, resolves);
});
