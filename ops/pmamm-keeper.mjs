// Call markets keeper (ADR 0038): opens a PREDICT pm-AMM binary market for each call of a
// Safecrack vault, resolves it from the vault's settled result on chain, and takes the
// liquidity back so the next vault can reuse it.
//
//   node ops/pmamm-keeper.mjs            run forever (a tick every TICK_SECS)
//   node ops/pmamm-keeper.mjs --once     one tick, then exit
//   node ops/pmamm-keeper.mjs setup      make the keeper key if missing, fund it, print balances
//
// Idempotent: market ids are derived from (pool, vault, call), so before creating anything
// the keeper looks the market up on chain; the state file is only a cache of what it did.
// Restarting never double-creates, and every step is retried on the next tick after an error.
//
// Env: SAFECRACK_API (default production /api/v1/game), PMAMM_RPC (default rpcUrl()),
// PMAMM_EVERY (open markets on every Nth vault, default 4; run with PMAMM_EVERY=2 while SOL allows), PMAMM_CALLS (calls per vault, default 5),
// PMAMM_LIQUIDITY (mUSDC per market, default 40), PMAMM_STATE (state file path).

import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { keyPath, loadDeployment, rpcUrl, connect, roundPda, log } from "./lib.mjs";
import {
  FAUCET_URL,
  PM_AMM_PROGRAM_ID,
  awaitingLpClaim,
  awaitingResolution,
  callMarketId,
  callMarketName,
  callsToList,
  emptyState,
  marketRecord,
  resolutionFor,
  shouldOpen,
  solTopUp,
} from "./pmamm-lib.mjs";

// The SDK and Anchor are CommonJS; load web3.js the same way so there is one PublicKey class.
const require = createRequire(import.meta.url);
const web3 = require("@solana/web3.js");
const { AnchorProvider, Wallet, BN } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");
const { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction } = require("@solana/spl-token");

const API = (process.env.SAFECRACK_API ?? "https://safecrack.playsafecrack.workers.dev/api/v1/game").replace(/\/$/, "");
const EVERY = Number(process.env.PMAMM_EVERY ?? 4); // one vault an hour
const CALLS = Number(process.env.PMAMM_CALLS ?? 5);
const LIQUIDITY = Number(process.env.PMAMM_LIQUIDITY ?? 8); // collateral per market
const TICK_SECS = 20;
// The collateral the call markets trade in. Safecrack's play-USDC by default (players already hold
// it for tickets, and the mUSDC faucet hit its daily cap on 2026-12-08); PMAMM_COLLATERAL=mUSDC
// mint switches to PREDICT's devnet mUSDC. The app reads the mint from each market account.
const PLAY_USDC = "4m6RasYPotduEiQqBZAgcrVuSNtCFmPCXfkHSXZv2grg";
const COLLATERAL = process.env.PMAMM_COLLATERAL ?? PLAY_USDC;
// Safecrack's own play-USDC faucet (50 per claim); the staging Worker has no human check.
const PLAY_FAUCET = process.env.SAFECRACK_FAUCET ?? "https://safecrack-staging.playsafecrack.workers.dev/api/v1/game/faucet";
const STATE_FILE = process.env.PMAMM_STATE ?? join(homedir(), ".config/safecrack/pmamm-keeper-state.json");
const KEY_FILE = "safecrack-pmamm-keeper.json";
const DEPLOYER_FILE = "potshot-devnet-deployer.json";
const SOL = web3.LAMPORTS_PER_SOL;
const SOL_CAP = 0.5 * SOL; // the most this keeper ever takes from the deployer, in total
const SOL_FLOOR = 0.15 * SOL;
const SOL_WANT = 0.3 * SOL;
const MIN_MUSDC = LIQUIDITY * CALLS * 1e6;
const MARKET_RENT = 0.03 * SOL; // measured on devnet: 0.0278 SOL per market with its liquidity (docs/research/pm-amm.md)
const SOL_RESERVE = 0.02 * SOL; // always kept for resolve and claim fees

// ---------- keys, state ----------

function keeperKeypair() {
  const path = keyPath(KEY_FILE);
  if (!existsSync(path)) {
    const kp = web3.Keypair.generate();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
    log(`made a new keeper key ${kp.publicKey.toBase58()} at ${path}`);
    return kp;
  }
  return web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}

const loadKp = (file) => web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath(file), "utf8"))));

export function loadState(file = STATE_FILE) {
  if (!existsSync(file)) return emptyState();
  return { ...emptyState(), ...JSON.parse(readFileSync(file, "utf8")) };
}

export function saveState(state, file = STATE_FILE) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(state, null, 1)}\n`);
  renameSync(`${file}.tmp`, file); // atomic: a crash never leaves half a file
}

// ---------- chain ----------

export function makeClient(keypair) {
  const connection = new web3.Connection(process.env.PMAMM_RPC ?? rpcUrl(), "confirmed");
  const provider = new AnchorProvider(connection, new Wallet(keypair), { commitment: "confirmed" });
  return PmAmmClient.fromProvider(provider, new web3.PublicKey(PM_AMM_PROGRAM_ID), new web3.PublicKey(COLLATERAL));
}

async function musdcBalance(client) {
  const ata = getAssociatedTokenAddressSync(client.collateralMint, client.walletPubkey());
  const bal = await client.connection.getTokenAccountBalance(ata).catch(() => null);
  return bal ? Number(bal.value.amount) : 0;
}

let faucetAfter = 0;
async function faucet(owner) {
  if (Date.now() < faucetAfter) return null;
  const play = COLLATERAL === PLAY_USDC;
  const res = await fetch(play ? PLAY_FAUCET : FAUCET_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(play ? { owner } : { wallet: owner }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 429) {
    const wait = Number(res.headers.get("retry-after") ?? 600);
    faucetAfter = Date.now() + wait * 1000;
    log(`faucet: wait ${wait}s`);
    return null;
  }
  faucetAfter = Date.now() + (play ? 900_000 : 3_600_000);
  if (!res.ok) throw new Error(`faucet ${res.status} ${JSON.stringify(body)}`);
  log(`faucet: +${play ? body.amount / 1e6 : body.amount} collateral, +${body.sol ?? 0} SOL (${body.signature})`);
  return body;
}

async function topUpSol(client, state) {
  const balance = await client.connection.getBalance(client.walletPubkey());
  const lamports = solTopUp({ balance, funded: state.solFunded, want: SOL_WANT, floor: SOL_FLOOR, cap: SOL_CAP });
  if (lamports <= 0) return balance;
  const from = loadKp(DEPLOYER_FILE);
  const tx = new web3.Transaction().add(
    web3.SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: client.walletPubkey(), lamports }),
  );
  const sig = await web3.sendAndConfirmTransaction(client.connection, tx, [from], { commitment: "confirmed" });
  state.solFunded += lamports;
  saveState(state);
  log(`sol: moved ${lamports / SOL} SOL from the deployer (total ${state.solFunded / SOL}) ${sig}`);
  return balance + lamports;
}

/** Create one call market with its liquidity, in one transaction. */
async function createCallMarket(client, { marketId, endTs, name }) {
  const authority = client.walletPubkey();
  const market = client.marketPda(new BN(marketId.toString()));
  const ixs = [
    web3.ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
    web3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000 }),
    await client.ix.initializeMarket({
      authority,
      marketId,
      endTs,
      name,
      initialPriceBps: 5000,
      collateralMint: client.collateralMint,
    }),
    createAssociatedTokenAccountIdempotentInstruction(
      authority,
      getAssociatedTokenAddressSync(client.collateralMint, authority),
      authority,
      client.collateralMint,
    ),
    await client.ix.depositLiquidity({
      signer: authority,
      market,
      amount: new BN(LIQUIDITY * 1e6),
      collateralMint: client.collateralMint,
    }),
  ];
  return { market: market.toBase58(), signature: await client.sendIxs(ixs) };
}

// ---------- the tick ----------

async function openMarkets(client, state, game, poolId) {
  const now = Math.floor(Date.now() / 1000);
  const legs = callsToList(game.pool.legs, CALLS);
  for (const round of game.taking) {
    if (!shouldOpen(round, now, EVERY)) continue;
    for (const leg of legs) {
      const marketId = callMarketId(poolId, round.id, leg);
      const pda = client.marketPda(new BN(marketId.toString())).toBase58();
      const rec = marketRecord(state, { poolId, roundId: round.id, leg, pda });
      rec.end = round.end;
      if (rec.created) continue;
      const onChain = await client.fetchMarket(new web3.PublicKey(pda));
      if (onChain) {
        rec.created = { at: now, signature: null, found: true };
        saveState(state);
        continue;
      }
      if ((await musdcBalance(client)) < LIQUIDITY * 1e6) {
        log("not enough collateral for a market; waiting for the faucet or the liquidity coming back");
        return;
      }
      if ((await client.connection.getBalance(client.walletPubkey())) < MARKET_RENT + SOL_RESERVE) {
        log("not enough SOL for another market; keeping the rest for resolve and claim (HUMAN-NEEDED H-PMAMM)");
        return;
      }
      const name = callMarketName(round.id, game.pool.legs[leg].label);
      const { signature } = await createCallMarket(client, { marketId, endTs: round.end, name });
      rec.created = { at: now, signature };
      saveState(state);
      log(`opened vault ${round.id} call ${leg + 1} ${pda} ${signature}`);
    }
  }
}

async function resolveMarkets(client, state, program, poolKey) {
  const now = Math.floor(Date.now() / 1000);
  for (const rec of awaitingResolution(state, now)) {
    const r = await program.account.round.fetchNullable(roundPda(poolKey, rec.roundId));
    const round = r && { state: r.state, result: r.hasResult ? r.resultMask : null };
    const side = resolutionFor(round, rec.leg);
    if (!side) continue;
    const m = await client.fetchMarket(new web3.PublicKey(rec.pda));
    if (!m) {
      rec.resolved = { at: now, signature: null, missing: true };
    } else if (m.resolved) {
      rec.resolved = { at: now, signature: null };
      rec.side = m.winningSide === 1 ? "yes" : "no";
    } else {
      const signature = await client.send.resolveMarket(new web3.PublicKey(rec.pda), side);
      rec.resolved = { at: now, signature };
      rec.side = side;
      log(`resolved vault ${rec.roundId} call ${rec.leg + 1} ${side.toUpperCase()} ${signature}`);
    }
    saveState(state);
  }
}

async function takeBackLiquidity(client, state) {
  for (const rec of awaitingLpClaim(state)) {
    if (rec.resolved?.missing) {
      rec.lp = { skipped: true };
      saveState(state);
      continue;
    }
    const market = new web3.PublicKey(rec.pda);
    const residuals = await client.send.claimLpResiduals(market);
    let winnings = null;
    try {
      winnings = await client.send.claimWinnings(market);
    } catch (e) {
      // nothing left on the winning side is fine (every winning token was claimed already)
      log(`claim winnings vault ${rec.roundId} call ${rec.leg + 1}: ${String(e.message ?? e).slice(0, 120)}`);
    }
    rec.lp = { residuals, winnings };
    saveState(state);
    log(`took back liquidity vault ${rec.roundId} call ${rec.leg + 1} ${residuals} ${winnings ?? ""}`);
  }
}

export { createCallMarket, openMarkets, resolveMarkets };

export async function tick(ctx) {
  const { client, state, program, poolKey, poolId } = ctx;
  const steps = [
    ["funds", async () => {
      await topUpSol(client, state);
      if ((await musdcBalance(client)) < MIN_MUSDC) await faucet(client.walletPubkey().toBase58());
    }],
    ["open", async () => {
      const res = await fetch(`${API}/state`);
      if (!res.ok) throw new Error(`state ${res.status}`);
      const game = await res.json();
      if (game.pool.address !== poolKey.toBase58()) throw new Error(`the API serves pool ${game.pool.address}, not ${poolKey.toBase58()}`);
      await openMarkets(client, state, game, poolId);
    }],
    ["resolve", () => resolveMarkets(client, state, program, poolKey)],
    ["claim", () => takeBackLiquidity(client, state)],
  ];
  // Each step stands alone: an RPC error in one never stops the others, and the next tick retries.
  for (const [name, run] of steps) {
    try {
      await run();
    } catch (e) {
      log(`${name}: ${String(e?.message ?? e).slice(0, 300)}`);
    }
  }
}

async function main() {
  const keypair = keeperKeypair();
  const client = makeClient(keypair);
  const state = loadState();
  const deployment = loadDeployment();
  const poolKey = new (await import("@solana/web3.js")).PublicKey(deployment.cryptoPool.address);
  const poolId = deployment.cryptoPool.poolId;
  const { program } = connect((await import("@solana/web3.js")).Keypair.generate()); // read-only use
  const ctx = { client, state, program, poolKey, poolId };
  log(`keeper ${keypair.publicKey.toBase58()} pool ${poolKey.toBase58()} every ${EVERY} vaults, ${CALLS} calls, ${LIQUIDITY} mUSDC; state ${STATE_FILE}`);

  if (process.argv[2] === "setup") {
    await topUpSol(client, state).catch((e) => log(`sol: ${e.message}`));
    if ((await musdcBalance(client)) < MIN_MUSDC) await faucet(keypair.publicKey.toBase58()).catch((e) => log(e.message));
    const sol = await client.connection.getBalance(keypair.publicKey);
    log(`balances: ${sol / SOL} SOL, ${(await musdcBalance(client)) / 1e6} mUSDC`);
    return;
  }
  for (;;) {
    await tick(ctx);
    if (process.argv.includes("--once")) return;
    await new Promise((r) => setTimeout(r, TICK_SECS * 1000));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.on("unhandledRejection", (e) => log(`unhandled: ${e?.message ?? e}`));
  main().catch((e) => {
    log(`fatal: ${e?.stack ?? e}`);
    process.exit(1);
  });
}
