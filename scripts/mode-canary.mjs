// Canary run for a new vault-mode pool (brief step 3, ADR 0012): four rounds on devnet before the
// mode goes live. Runs while the pool is still "draft" in deployments/devnet.json, so the
// Railway crank leaves it alone and this script is the only one driving it.
//
//   node scripts/mode-canary.mjs <pool address> [<pool address> ...] [--dry-run]
//
// Per pool, four consecutive rounds:
//   A  every possible ticket (one per pick combination)  -> settle with a winner, then claims
//   B  one ticket                                         -> settle, usually a rollover
//   C  one ticket, start price never recorded             -> void, then the refund claim
//   D  one ticket                                         -> settle after the void
// Every signature goes to deployments/mode-canary-devnet.json. Copy them into
// docs/research/vault-modes-canary.md, then set the pool "live" (deployments + registry).
// --dry-run never reads the ops key and sends nothing: it builds every instruction of the plan.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  BN, ROOT, USDC, connect, loadDeployment, log, now, opsKeypair, roundPda, send, ticketPda, vaultPda,
} from "../ops/lib.mjs";

const opsRequire = createRequire(new URL("../ops/package.json", import.meta.url));
const { Keypair, PublicKey } = opsRequire("@solana/web3.js");
const {
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
} = opsRequire("@solana/spl-token");

const OFF = 4;
const RESULTS = join(ROOT, "deployments/mode-canary-devnet.json");
const argv = process.argv.slice(2);
const dry = argv.includes("--dry-run");
const targets = argv.filter((a) => !a.startsWith("--"));
if (!targets.length) {
  console.error("usage: node scripts/mode-canary.mjs <pool address>... [--dry-run]");
  process.exit(2);
}

const ops = dry ? Keypair.generate() : opsKeypair();
const { provider, program } = connect(ops);
const d = loadDeployment();
const mint = new PublicKey(d.mint);
const results = existsSync(RESULTS) ? JSON.parse(readFileSync(RESULTS, "utf8")) : { pools: {} };
const save = () => !dry && writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ata = (owner) => getAssociatedTokenAddressSync(mint, owner, true);
const errName = (e) =>
  [...(e?.logs ?? []), e?.message ?? ""].join("\n").match(/Error Code: (\w+)/)?.[1] ?? e?.message;
const M = program.methods;

/** Every picks mask a ticket may use: off legs must be "no". */
export function allowedPicks(legs) {
  const off = legs.reduce((m, l, i) => (l.kind === OFF ? m | (1 << i) : m), 0);
  return Array.from({ length: 32 }, (_, p) => p).filter((p) => (p & off) === 0);
}

async function runPool(entry, poolAcc) {
  const pool = new PublicKey(entry.address);
  const tag = `${entry.mode} ${entry.address.slice(0, 6)}`;
  const out = (results.pools[entry.address] ??= { mode: entry.mode, steps: [], rounds: {} });
  const step = async (name, ixs, signers = []) => {
    if (dry) {
      log(tag, "plan:", name, `(${ixs.length} instructions)`);
      return "dry-run";
    }
    const sig = await send(provider, ixs, signers);
    out.steps.push({ name, sig, at: new Date().toISOString() });
    save();
    log(tag, name, sig.slice(0, 16));
    return sig;
  };
  const tryStep = async (name, build, signers) => {
    try {
      return await step(name, await build(), signers);
    } catch (e) {
      const n = errName(e);
      if (n !== "NoValidPrice") log(tag, name, "failed:", n);
      return null;
    }
  };

  const secs = poolAcc.roundSecs;
  const window = poolAcc.priceWindowSecs;
  const first = poolAcc.firstLockTs.toNumber();
  const t0 = Math.max(now(), first - 2 * secs);
  const start = Math.max(poolAcc.nextRound.toNumber(), Math.floor((t0 - first) / secs) + 1);
  const picksAll = allowedPicks(poolAcc.legs);
  const plan = [
    { id: start, label: "A win", picks: picksAll },
    { id: start + 1, label: "B rollover", picks: [0] },
    { id: start + 2, label: "C void", picks: [0], skipStart: true },
    { id: start + 3, label: "D settle", picks: [picksAll[picksAll.length - 1]] },
  ];
  const player = Keypair.generate();
  const lock = (id) => first + id * secs;
  const roundKey = (id) => roundPda(pool, id);
  const feeds = { feed0: poolAcc.feedAccounts[0], feed1: poolAcc.nFeeds > 1 ? poolAcc.feedAccounts[1] : null };

  await step("player gets play-USDC", [
    createAssociatedTokenAccountIdempotentInstruction(ops.publicKey, ata(player.publicKey), player.publicKey, mint),
    createMintToInstruction(mint, ata(player.publicKey), ops.publicKey, BigInt(picksAll.length + 3) * BigInt(poolAcc.stake.toString())),
  ]);

  const state = Object.fromEntries(plan.map((r) => [r.id, { opened: false, closed: false, claimed: false }]));
  for (;;) {
    const t = now();
    for (const r of plan) {
      const s = state[r.id];
      const key = roundKey(r.id);
      if (!s.opened && lock(r.id) - t <= 2 * secs && lock(r.id) > t + 20) {
        const opened = await tryStep(`round ${r.id} (${r.label}): open`, () =>
          M.openRound(new BN(r.id), new BN(0), new BN(0))
            .accountsPartial({ pool, round: key, payer: ops.publicKey, authority: ops.publicKey })
            .instruction(),
        );
        if (!opened) continue;
        s.opened = true;
        for (const picks of r.picks) {
          await tryStep(
            `round ${r.id}: ticket ${picks.toString(2).padStart(5, "0")}`,
            () =>
              M.enter(picks, PublicKey.default)
                .accountsPartial({
                  pool, round: key, ticket: ticketPda(key, player.publicKey, picks), owner: player.publicKey,
                  payer: ops.publicKey, ownerToken: ata(player.publicKey), vault: vaultPda(pool), mint,
                })
                .instruction(),
            [player],
          );
        }
      }
      if (dry) continue;
      if (!s.opened || s.closed) continue;
      const round = await program.account.round.fetch(key);
      const lk = round.lockTs.toNumber();
      const end = round.endTs.toNumber();
      const has = (pts) => pts.slice(0, poolAcc.nFeeds).every((p) => p.publishTs.toNumber() !== 0);
      if (!r.skipStart && t >= lk && t <= lk + window && !has(round.start))
        await tryStep(`round ${r.id}: start price`, () => M.recordPrice(0).accountsPartial({ pool, round: key, ...feeds }).instruction());
      if (t >= end && t <= end + window && has(round.start) && !has(round.end))
        await tryStep(`round ${r.id}: end price`, () => M.recordPrice(1).accountsPartial({ pool, round: key, ...feeds }).instruction());
      // Rounds close in order: only after every earlier planned round has closed.
      if (plan.some((p) => p.id < r.id && !state[p.id].closed)) continue;
      const fresh = await program.account.round.fetch(key);
      let closed = null;
      if (has(fresh.start) && has(fresh.end)) {
        closed = await tryStep(`round ${r.id} (${r.label}): settle`, () =>
          M.settle().accountsPartial({ pool, round: key }).instruction(),
        );
      } else if ((!has(fresh.start) && t > lk + window) || (!has(fresh.end) && t > end + window)) {
        closed = await tryStep(`round ${r.id} (${r.label}): void`, () =>
          M.voidRound().accountsPartial({ pool, round: key, authority: ops.publicKey }).instruction(),
        );
      }
      if (!closed) continue;
      s.closed = true;
      const done = await program.account.round.fetch(key);
      out.rounds[r.id] = {
        label: r.label,
        state: ["open", "settled", "void"][done.state],
        resultMask: done.resultMask.toString(2).padStart(5, "0"),
        tickets: done.tickets,
        pot: done.pot.toNumber() / USDC,
        winners: done.winners,
        share: done.share.toNumber() / USDC,
      };
      save();
      for (const picks of r.picks) {
        await tryStep(`round ${r.id}: claim ${picks.toString(2).padStart(5, "0")}`, () =>
          M.claim()
            .accountsPartial({
              pool, round: key, ticket: ticketPda(key, player.publicKey, picks), rentPayer: ops.publicKey,
              vault: vaultPda(pool), mint, ownerToken: ata(player.publicKey), posterToken: null,
            })
            .instruction(),
        );
      }
      s.claimed = true;
    }
    if (dry || plan.every((r) => state[r.id].claimed)) break;
    await sleep(5_000);
  }
  const pass = Object.values(out.rounds);
  out.passed =
    !dry &&
    pass.length === 4 &&
    pass.some((r) => r.state === "void") &&
    pass.some((r) => r.state === "settled" && r.winners > 0);
  save();
  log(tag, dry ? "dry run planned" : out.passed ? "canary passed" : "canary finished without a win or a void: run again");
}

const entries = targets.map((a) => {
  const e = (d.modePools ?? []).find((p) => p.address === a);
  if (!e) throw new Error(`${a} is not in deployments/devnet.json modePools`);
  if (e.status !== "draft") throw new Error(`${a} is ${e.status}: the crank drives it, canary only runs on drafts`);
  return e;
});
await Promise.all(
  entries.map(async (e) => {
    const acc = await program.account.pool.fetch(new PublicKey(e.address));
    await runPool(e, acc);
  }),
);
process.exit(0);
