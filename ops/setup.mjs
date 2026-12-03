// One-time devnet setup: ops + resolver keys, play-USDC mint, the SOL/BTC
// oracle pool and the manual sports pool. Safe to re-run; it skips what exists.
//
//   node setup.mjs

import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Keypair, LAMPORTS_PER_SOL, SystemProgram, PublicKey } from "@solana/web3.js";
import { createMint, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  BN, PYTH, LEG, USDC, connect, loadKeypair, opsKeypair, loadDeployment, saveDeployment,
  poolPda, vaultPda, label, send, log, PROGRAM_ID,
} from "./lib.mjs";

const ROUND_SECS = 15 * 60;

function ensureKey(file) {
  const path = join(homedir(), ".config/solana", file);
  if (!existsSync(path)) {
    const kp = Keypair.generate();
    writeFileSync(path, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
    log("created", file, kp.publicKey.toBase58());
  }
  return loadKeypair(file);
}

async function topUp(connection, provider, to, minSol, amountSol) {
  const bal = await connection.getBalance(to);
  if (bal >= minSol * LAMPORTS_PER_SOL) return;
  await send(provider, [
    SystemProgram.transfer({
      fromPubkey: provider.wallet.publicKey,
      toPubkey: to,
      lamports: Math.round(amountSol * LAMPORTS_PER_SOL),
    }),
  ]);
  log("sent", amountSol, "SOL to", to.toBase58());
}

const deployer = loadKeypair("potshot-devnet-deployer.json");
const ops = ensureKey("potshot-ops.json");
const resolver = ensureKey("potshot-resolver.json");

const fund = connect(deployer);
await topUp(fund.connection, fund.provider, ops.publicKey, 1.0, 2.0);
await topUp(fund.connection, fund.provider, resolver.publicKey, 0.02, 0.05);

const { connection, provider, program } = connect(ops);
const d = loadDeployment() ?? {
  cluster: "devnet",
  programId: PROGRAM_ID.toBase58(),
  ops: ops.publicKey.toBase58(),
  resolver: resolver.publicKey.toBase58(),
};

if (!d.mint) {
  const mint = await createMint(connection, ops, ops.publicKey, null, 6, undefined, undefined, TOKEN_PROGRAM_ID);
  d.mint = mint.toBase58();
  log("play-USDC mint", d.mint);
  saveDeployment(d);
}
const mint = new PublicKey(d.mint);

async function createPool(key, args) {
  if (d[key]) return;
  const pool = poolPda(ops.publicKey, args.poolId);
  const ix = await program.methods
    .createPool(args)
    .accountsPartial({
      creator: ops.publicKey,
      pool,
      mint,
      vault: vaultPda(pool),
    })
    .instruction();
  await send(provider, [ix]);
  d[key] = { address: pool.toBase58(), vault: vaultPda(pool).toBase58(), poolId: args.poolId };
  saveDeployment(d);
  log(key, "pool", pool.toBase58());
}

const leg = (kind, a, b, bps, text) => ({ kind, a, b, bps, label: label(text) });
const zeroId = new Array(32).fill(0);

// First lock: the next quarter hour that is at least 5 minutes away.
const t = Math.floor(Date.now() / 1000) + 5 * 60;
const firstLock = Math.ceil(t / ROUND_SECS) * ROUND_SECS;

// Pool 0 used a 60 s price window, but the devnet BTC push feed can go 70 s or
// more between updates, so a round could miss its start price. Pool 2 replaces it.
if (d.cryptoPool?.poolId === 0) {
  d.retiredPools = [...(d.retiredPools ?? []), d.cryptoPool];
  delete d.cryptoPool;
  saveDeployment(d);
}

await createPool("cryptoPool", {
  poolId: 2,
  kind: 0,
  stake: new BN(5 * USDC),
  posterCutBps: 500,
  roundSecs: ROUND_SECS,
  priceWindowSecs: 180,
  maxConfBps: 50,
  valveRounds: 8,
  nFeeds: 2,
  feedIds: [Array.from(Buffer.from(PYTH.SOL.feedId, "hex")), Array.from(Buffer.from(PYTH.BTC.feedId, "hex"))],
  feedAccounts: [PYTH.SOL.account, PYTH.BTC.account],
  legs: [
    leg(LEG.UP, 0, 0, 0, "SOL ends higher"),
    leg(LEG.UP, 1, 0, 0, "BTC ends higher"),
    leg(LEG.BEATS, 0, 1, 0, "SOL beats BTC"),
    leg(LEG.MOVES, 0, 0, 17, "SOL moves more than 0.17%"),
    leg(LEG.MOVES, 1, 0, 13, "BTC moves more than 0.13%"),
  ],
  resolver: PublicKey.default,
  firstLockTs: new BN(firstLock),
});

await createPool("sportsPool", {
  poolId: 1,
  kind: 1,
  stake: new BN(5 * USDC),
  posterCutBps: 500,
  roundSecs: 0,
  priceWindowSecs: 0,
  maxConfBps: 0,
  valveRounds: 0,
  nFeeds: 0,
  feedIds: [zeroId, zeroId],
  feedAccounts: [PublicKey.default, PublicKey.default],
  legs: [1, 2, 3, 4, 5].map((i) => leg(LEG.MANUAL, 0, 0, 0, `Match ${i}`)),
  resolver: resolver.publicKey,
  firstLockTs: new BN(0),
});

const pool = await program.account.pool.fetch(new PublicKey(d.cryptoPool.address));
log("crypto pool first lock", new Date(pool.firstLockTs.toNumber() * 1000).toISOString());
log("deployment saved to deployments/devnet.json");
process.exit(0);
