// Keeps the pools moving: opens oracle rounds on schedule, records Pyth
// prices at lock and end, settles rounds in order, voids rounds whose price
// never came, and pays every ticket (winners, poster cuts, refunds, losers'
// rent) so nobody has to come back to claim.
//
//   node crank.mjs            run forever
//   node crank.mjs --once     one pass, then exit

import { PublicKey } from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
} from "@solana/spl-token";
import {
  BN, PYTH, ROUND, NONE, connect, opsKeypair, loadDeployment, roundPda, ticketsOfRound,
  send, now, log,
} from "./lib.mjs";
import { modePoolsOf, roundAllowed } from "./mode-schedule.mjs";

const TICK_MS = 10_000;
const SWEEP_EVERY_TICKS = 30; // full unpaid-ticket sweep about every 5 minutes

const ops = opsKeypair();
const { provider, program } = connect(ops);
const d = loadDeployment();
const mint = new PublicKey(d.mint);
const pools = [
  { name: "crypto", address: new PublicKey(d.cryptoPool.address) },
  { name: "sports", address: new PublicKey(d.sportsPool.address) },
  // Old pools only finish the rounds they already opened.
  ...(d.retiredPools ?? []).map((p) => ({ name: `old pool ${p.poolId}`, address: new PublicKey(p.address), retired: true })),
  // Vault-mode pools (scripts/create-mode-pool.mjs): new rounds only inside the mode's schedule,
  // ticked every MODE_EVERY_TICKS to keep RPC use down (ADR 0012). "ended" ones only finish.
  ...modePoolsOf(d).map((p) => ({
    name: `${p.mode} pool ${p.poolId}`,
    address: new PublicKey(p.address),
    retired: p.status === "ended",
    mode: p,
  })),
];
const MODE_EVERY_TICKS = 3;

const hasPrices = (points, n) => points.slice(0, n).every((p) => p.publishTs.toNumber() !== 0);
const isNone = (bn) => bn.eq(NONE);
const errName = (e) => e?.error?.errorCode?.code ?? e?.logs?.find((l) => l.includes("Error Code"))?.match(/Error Code: (\w+)/)?.[1] ?? e?.message;

async function tryIx(what, build) {
  try {
    const sig = await send(provider, [await build()]);
    log(what, "ok", sig.slice(0, 12));
    return true;
  } catch (e) {
    const name = errName(e);
    if (name !== "NoValidPrice") log(what, "failed:", name);
    return false;
  }
}

/** Unclosed rounds of a pool, oldest first, by walking `prev` back from the last opened. */
async function openRounds(poolKey, pool) {
  const out = [];
  if (isNone(pool.lastOpened)) return out;
  let id = pool.lastOpened;
  for (let i = 0; i < 50; i++) {
    const key = roundPda(poolKey, id);
    const round = await program.account.round.fetchNullable(key);
    if (!round) break;
    if (round.state === ROUND.OPEN) out.unshift({ key, round });
    if (isNone(round.prev) || round.prev.eq(pool.lastClosed)) break;
    id = round.prev;
  }
  return out;
}

async function openDueRounds(poolKey, pool, mode) {
  const secs = pool.roundSecs;
  const first = pool.firstLockTs.toNumber();
  const t = now();
  let id = t < first ? 0 : Math.floor((t - first) / secs) + 1;
  id = Math.max(id, pool.nextRound.toNumber());
  for (; first + id * secs - t <= 2 * secs; id++) {
    if (mode && !roundAllowed(mode.schedule, mode.startsAt ?? null, mode.endsAt ?? null, first + id * secs)) continue;
    await tryIx(`open round ${id}`, () =>
      program.methods
        .openRound(new BN(id), new BN(0), new BN(0))
        .accountsPartial({ pool: poolKey, round: roundPda(poolKey, id), payer: ops.publicKey, authority: ops.publicKey })
        .instruction(),
    );
  }
}

// Each pool's own feeds: the main pool's are [SOL, BTC]; a BTC-only mode pool has BTC first.
const recordPrice = (poolKey, key, phase, pool) =>
  program.methods
    .recordPrice(phase)
    .accountsPartial({
      pool: poolKey,
      round: key,
      feed0: pool ? pool.feedAccounts[0] : PYTH.SOL.account,
      feed1: pool ? (pool.nFeeds > 1 ? pool.feedAccounts[1] : null) : PYTH.BTC.account,
    })
    .instruction();

async function payTickets(poolKey, pool, roundKey, round) {
  const tickets = await ticketsOfRound(program, roundKey);
  for (const { publicKey, account: t } of tickets) {
    const ixs = [];
    let posterToken = null;
    if (t.hasPoster) {
      posterToken = getAssociatedTokenAddressSync(mint, t.poster, true);
      ixs.push(createAssociatedTokenAccountIdempotentInstruction(ops.publicKey, posterToken, t.poster, mint));
    }
    ixs.push(
      await program.methods
        .claim()
        .accountsPartial({
          pool: poolKey,
          round: roundKey,
          ticket: publicKey,
          rentPayer: t.rentPayer,
          vault: pool.vault,
          mint,
          ownerToken: getAssociatedTokenAddressSync(mint, t.owner, true),
          posterToken,
        })
        .instruction(),
    );
    try {
      await send(provider, ixs);
      log(`paid ticket ${publicKey.toBase58().slice(0, 6)} of round ${round.id}`);
    } catch (e) {
      log(`claim ${publicKey.toBase58().slice(0, 6)} failed:`, errName(e));
    }
  }
}

async function tickPool({ name, address, retired, mode }) {
  const pool = await program.account.pool.fetch(address);
  const oracle = pool.kind === 0;
  if (oracle && !retired) await openDueRounds(address, pool, mode);

  const rounds = await openRounds(address, pool);
  const t = now();
  const window = pool.priceWindowSecs;
  const n = pool.nFeeds;
  for (const [i, { key, round }] of rounds.entries()) {
    const lock = round.lockTs.toNumber();
    const end = round.endTs.toNumber();
    const tag = `${name} round ${round.id}`;
    if (oracle) {
      if (t >= lock && !hasPrices(round.start, n) && t <= lock + window + 30)
        await tryIx(`${tag} start price`, () => recordPrice(address, key, 0, pool));
      if (t >= end && !hasPrices(round.end, n) && t <= end + window + 30)
        await tryIx(`${tag} end price`, () => recordPrice(address, key, 1, pool));
    }
    if (i !== 0 || t < end) continue; // only the oldest round can close

    const fresh = await program.account.round.fetch(key);
    const ready = oracle ? hasPrices(fresh.start, n) && hasPrices(fresh.end, n) : fresh.hasResult;
    const missed = oracle
      ? (!hasPrices(fresh.start, n) && t > lock + window) || (!hasPrices(fresh.end, n) && t > end + window)
      : false; // manual rounds are voided by the resolver or after the grace period
    let closed = false;
    if (ready) {
      closed = await tryIx(`${tag} settle`, () =>
        program.methods.settle().accountsPartial({ pool: address, round: key }).instruction(),
      );
    } else if (missed) {
      closed = await tryIx(`${tag} void`, () =>
        program.methods.voidRound().accountsPartial({ pool: address, round: key, authority: ops.publicKey }).instruction(),
      );
    }
    if (closed) {
      const done = await program.account.round.fetch(key);
      log(`${tag}: result ${done.resultMask.toString(2).padStart(5, "0")} pot ${done.pot.toNumber() / 1e6} winners ${done.winners} share ${done.share.toNumber() / 1e6}`);
      await payTickets(address, pool, key, done);
    }
  }
}

/** Pay any ticket whose round is already finished (after a restart or a failed claim). */
async function sweep() {
  const tickets = await program.account.ticket.all();
  const byRound = new Map();
  for (const t of tickets) byRound.set(t.account.round.toBase58(), true);
  for (const roundKey of byRound.keys()) {
    const key = new PublicKey(roundKey);
    const round = await program.account.round.fetch(key);
    if (round.state === ROUND.OPEN) continue;
    const pool = await program.account.pool.fetch(round.pool);
    await payTickets(round.pool, pool, key, round);
  }
}

const once = process.argv.includes("--once");
log("crank started as", ops.publicKey.toBase58());
for (let tick = 0; ; tick++) {
  for (const p of pools) {
    if (p.mode && tick % MODE_EVERY_TICKS !== 0) continue;
    try {
      await tickPool(p);
    } catch (e) {
      log(p.name, "tick error:", errName(e));
    }
  }
  if (tick % SWEEP_EVERY_TICKS === 0) {
    try {
      await sweep();
    } catch (e) {
      log("sweep error:", errName(e));
    }
  }
  if (once) break;
  await new Promise((r) => setTimeout(r, TICK_MS));
}
process.exit(0);
