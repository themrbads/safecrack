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
import { settleable } from "./duel-settle.mjs";
import {
  ACTIVITY_LOOKBACK, MAX_LIVE_POOLS, MIN_OPS_SOL,
  mayOpenRound, modePoolsOf, openablePools, parseMinOpsSol, roundAllowed,
} from "./mode-schedule.mjs";

const TICK_MS = 10_000;
const SWEEP_EVERY_TICKS = 30; // full unpaid-ticket sweep about every 5 minutes

const ops = opsKeypair();
// RPC_URLS="public,helius" lets the crank fail over on a 429 (ADR 0012 G); the relayer never shares it.
const { connection, provider, program } = connect(ops, { failover: true });
const d = loadDeployment();
const mint = new PublicKey(d.mint);
const asKey = (what, address) => {
  try {
    return new PublicKey(address);
  } catch {
    log(`${what}: "${address}" is not a public key, skipped`);
    return null;
  }
};
const keyed = (list) => list.filter((p) => p.address);
const pools = keyed([
  { name: "crypto", address: new PublicKey(d.cryptoPool.address) },
  { name: "sports", address: new PublicKey(d.sportsPool.address) },
  // Old pools only finish the rounds they already opened.
  ...(d.retiredPools ?? []).map((p) => ({ name: `old pool ${p.poolId}`, address: asKey("retired pool", p.address), retired: true })),
]);
// Vault-mode pools (scripts/create-mode-pool.mjs): new rounds only inside the mode's schedule,
// ticked every MODE_EVERY_TICKS to keep RPC use down (ADR 0012). A bad entry is logged and skipped,
// never a crash: the classic game must keep running.
const modeEntries = modePoolsOf(d, (m) => log("devnet.json", m));
for (const p of modeEntries) {
  const address = asKey(`${p.mode} pool ${p.poolId}`, p.address);
  if (address) pools.push({ name: `${p.mode} pool ${p.poolId}`, address, mode: p });
}
const MODE_EVERY_TICKS = 3;
const REGISTRY_EVERY_MS = 5 * 60_000;
const LOW_BALANCE_LOG_MS = 10 * 60_000;
const minOpsSol = parseMinOpsSol(process.env.MIN_OPS_SOL, MIN_OPS_SOL, (m) => log(m));

// Opening rules for mode pools, refreshed once per mode pass (ADR 0012 D, F).
const gate = { canOpen: new Set(), lowBalance: false };
let registry = null; // Map pool address -> status from the Worker; the last good one if a read fails, null before the first
if (modeEntries.length && !process.env.MODES_STATUS_URL) {
  log("MODES_STATUS_URL is not set: an admin ending a pool in the registry will not stop the crank, only devnet.json does");
}
let registryAt = 0;
let lowBalanceLoggedAt = 0;

/** The registry (D1) is where an admin ends a mode; the crank follows devnet.json too, so honour both. */
async function refreshRegistry() {
  const url = process.env.MODES_STATUS_URL;
  if (!url || Date.now() - registryAt < REGISTRY_EVERY_MS) return;
  registryAt = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { items } = await res.json();
    registry = new Map(items.map((r) => [r.pool, r.status]));
  } catch (e) {
    // Keep the last good answer: an ended pool must not reopen because D1 blinked. Retry in a minute.
    log(registry ? "modes registry unreadable, keeping the last answer:" : "modes registry unreadable, using devnet.json only:", e.message);
    registryAt = Date.now() - REGISTRY_EVERY_MS + 60_000;
  }
}

async function refreshGate() {
  await refreshRegistry();
  gate.canOpen = openablePools(modeEntries, registry, MAX_LIVE_POOLS, (m) => log(m));
  const sol = (await connection.getBalance(ops.publicKey)) / 1e9;
  gate.lowBalance = sol < minOpsSol;
  if (gate.lowBalance && Date.now() - lowBalanceLoggedAt > LOW_BALANCE_LOG_MS) {
    lowBalanceLoggedAt = Date.now();
    log(`!! LOW OPS BALANCE: ${sol.toFixed(3)} SOL is under ${minOpsSol} SOL. Mode pools open no new rounds until it is topped up (devnet airdrop is closed). Settling and refunds still run.`);
  }
}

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

/** Tickets in the last few opened rounds, and the lock time of the latest: "did anyone play here lately?" */
async function recentActivity(poolKey, pool) {
  let tickets = 0;
  let lastLockTs = null;
  let id = pool.lastOpened;
  for (let i = 0; i < ACTIVITY_LOOKBACK && !isNone(id); i++) {
    const round = await program.account.round.fetchNullable(roundPda(poolKey, id));
    if (!round) break;
    if (i === 0) lastLockTs = round.lockTs.toNumber();
    tickets += round.tickets;
    id = round.prev;
  }
  return { tickets, lastLockTs };
}

async function openDueRounds(poolKey, pool, mode, canOpen) {
  const secs = pool.roundSecs;
  const first = pool.firstLockTs.toNumber();
  const t = now();
  let id = t < first ? 0 : Math.floor((t - first) / secs) + 1;
  id = Math.max(id, pool.nextRound.toNumber());
  let activity = null;
  for (; first + id * secs - t <= 2 * secs; id++) {
    const lockTs = first + id * secs;
    if (mode) {
      // Round accounts are never closed, so each one costs ~ROUND_RENT_SOL for good: only open a
      // round the schedule allows, the ops balance can afford, and someone is likely to use.
      if (!canOpen || !roundAllowed(mode.schedule, mode.startsAt ?? null, mode.endsAt ?? null, lockTs)) continue;
      activity ??= await recentActivity(poolKey, pool);
      if (!mayOpenRound({ lockTs, lastLockTs: activity.lastLockTs, recentTickets: activity.tickets, carry: pool.carry.toNumber() })) continue;
    }
    const opened = await tryIx(`open round ${id}`, () =>
      program.methods
        .openRound(new BN(id), new BN(0), new BN(0))
        .accountsPartial({ pool: poolKey, round: roundPda(poolKey, id), payer: ops.publicKey, authority: ops.publicKey })
        .instruction(),
    );
    if (opened && mode) activity.lastLockTs = lockTs; // the next id in this pass is spaced from this one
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
  const canOpen = !mode || (gate.canOpen.has(address.toBase58()) && !gate.lowBalance);
  if (oracle && !retired) {
    // Opening is the part that can fail on a bad config; settling and refunds below must still run.
    try {
      await openDueRounds(address, pool, mode, canOpen);
    } catch (e) {
      log(name, "could not open rounds, still settling:", errName(e));
    }
  }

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

/**
 * Head-to-head duels whose round has finished: anyone may settle them (programs/safecrack
 * settle_duel), so the crank does it and the players never have to. Both payouts go to the players'
 * own token accounts; the crank makes them if missing (a few cents of rent) so a settle never fails
 * on that. Bounded per sweep; a failure is logged and the next sweep retries it.
 */
async function settleDuels() {
  const duels = await program.account.duel.all();
  const accepted = duels.filter((x) => x.account.state === 1);
  if (!accepted.length) return;
  const rounds = new Map();
  for (const key of new Set(accepted.map((x) => x.account.round.toBase58()))) {
    try {
      rounds.set(key, (await program.account.round.fetch(new PublicKey(key))).state);
    } catch {
      // A round that cannot be read yet is simply left for the next sweep.
    }
  }
  for (const { publicKey, account: du } of settleable(accepted, rounds)) {
    const challengerToken = getAssociatedTokenAddressSync(mint, du.challenger, true);
    const opponentToken = getAssociatedTokenAddressSync(mint, du.opponent, true);
    try {
      await send(provider, [
        createAssociatedTokenAccountIdempotentInstruction(ops.publicKey, challengerToken, du.challenger, mint),
        createAssociatedTokenAccountIdempotentInstruction(ops.publicKey, opponentToken, du.opponent, mint),
        await program.methods
          .settleDuel()
          .accountsPartial({
            duel: publicKey,
            round: du.round,
            rentPayer: du.rentPayer,
            challengerToken,
            opponentToken,
            mint,
          })
          .instruction(),
      ]);
      log(`settled duel ${publicKey.toBase58().slice(0, 6)}`);
    } catch (e) {
      log(`settle duel ${publicKey.toBase58().slice(0, 6)} failed:`, errName(e));
    }
  }
}

const once = process.argv.includes("--once");
log("crank started as", ops.publicKey.toBase58());
for (let tick = 0; ; tick++) {
  if (tick % MODE_EVERY_TICKS === 0 && modeEntries.length) {
    try {
      await refreshGate();
    } catch (e) {
      log("mode gate error, mode pools open nothing this pass:", errName(e));
      gate.canOpen = new Set();
    }
  }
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
    try {
      await settleDuels();
    } catch (e) {
      log("duel settle error:", errName(e));
    }
  }
  if (once) break;
  await new Promise((r) => setTimeout(r, TICK_MS));
}
process.exit(0);
