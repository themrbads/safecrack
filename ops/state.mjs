// Read model for the phone app, so browsers never need an RPC key:
// pot, rounds taking tickets, the running round with live prices, recent
// results, the tickets you can tail, and the caller's own balance and tickets.

import { PublicKey, Transaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, getAccount } from "@solana/spl-token";
import { BN, NONE, ROUND, PYTH, labelText, roundPda, ticketPda, vaultPda, ticketsOfRound, priority, now } from "./lib.mjs";

const CACHE_MS = 3_000;
const RECENT = 8;

function readPyth(data) {
  const price = Number(data.readBigInt64LE(73));
  const expo = data.readInt32LE(89);
  return { price: price * 10 ** expo, publishTs: Number(data.readBigInt64LE(93)) };
}

const point = (p) => (p.publishTs.toNumber() === 0 ? null : { price: p.price.toNumber() * 10 ** p.expo, publishTs: p.publishTs.toNumber() });

function legOutcome(leg, s, e) {
  const ch = (i) => (e[i] - s[i]) / s[i];
  if (leg.kind === 0) return e[leg.a] > s[leg.a];
  if (leg.kind === 1) return ch(leg.a) > ch(leg.b);
  if (leg.kind === 2) return Math.abs(ch(leg.a)) * 10_000 > leg.bps;
  return null;
}

const roundView = (id, r) => ({
  id,
  lock: r.lockTs.toNumber(),
  end: r.endTs.toNumber(),
  state: r.state,
  tickets: r.tickets,
  stakes: r.stakes.toNumber(),
  pickCounts: r.pickCounts,
  start: r.start.map(point),
  endPrices: r.end.map(point),
  result: r.hasResult ? r.resultMask : null,
  pot: r.pot.toNumber(),
  winners: r.winners,
  share: r.share.toNumber(),
  paidScore: r.paidScore,
});

const ticketView = (t) => ({
  address: t.publicKey.toBase58(),
  round: t.account.round.toBase58(),
  owner: t.account.owner.toBase58(),
  picks: t.account.picks,
  poster: t.account.hasPoster ? t.account.poster.toBase58() : null,
});

export function makeState({ connection, program, deployment, relayer }) {
  const mint = new PublicKey(deployment.mint);
  const poolKey = new PublicKey(deployment.cryptoPool.address);
  let cache = { at: 0, value: null };

  async function global() {
    if (Date.now() - cache.at < CACHE_MS && cache.value) return cache.value;
    const pool = await program.account.pool.fetch(poolKey);
    const t = now();
    const legs = pool.legs.map((l) => ({ kind: l.kind, a: l.a, b: l.b, bps: l.bps, label: labelText(l.label) }));

    // Unclosed rounds by walking `prev` from the newest.
    const live = [];
    if (!pool.lastOpened.eq(NONE)) {
      let id = pool.lastOpened;
      for (let i = 0; i < 8; i++) {
        const r = await program.account.round.fetchNullable(roundPda(poolKey, id));
        if (!r) break;
        if (r.state === ROUND.OPEN) live.unshift(roundView(id.toNumber(), r));
        if (r.prev.eq(NONE) || r.prev.eq(pool.lastClosed)) break;
        id = r.prev;
      }
    }

    // Recent closed rounds: ids just below and including lastClosed.
    let recent = [];
    if (!pool.lastClosed.eq(NONE)) {
      const top = pool.lastClosed.toNumber();
      const ids = Array.from({ length: Math.min(RECENT, top + 1) }, (_, i) => top - i);
      const rs = await program.account.round.fetchMultiple(ids.map((i) => roundPda(poolKey, i)));
      recent = ids.map((id, i) => rs[i] && roundView(id, rs[i])).filter(Boolean);
    }

    const feeds = await connection.getMultipleAccountsInfo([PYTH.SOL.account, PYTH.BTC.account]);
    const prices = feeds.map((f) => (f ? readPyth(f.data) : null));

    const taking = live.filter((r) => t < r.lock);
    const running = live.find((r) => t >= r.lock) ?? null;
    if (running && running.start.every(Boolean) && prices.every(Boolean)) {
      const s = running.start.map((p) => p.price);
      const e = prices.map((p) => p.price);
      running.liveMask = legs.reduce((m, leg, i) => (legOutcome(leg, s, e) ? m | (1 << i) : m), 0);
    }

    const ticketRounds = [...taking, ...(running ? [running] : [])];
    const tickets = (
      await Promise.all(ticketRounds.map((r) => ticketsOfRound(program, roundPda(poolKey, r.id))))
    ).flat().map(ticketView);
    const roundIdByKey = Object.fromEntries(ticketRounds.map((r) => [roundPda(poolKey, r.id).toBase58(), r.id]));
    tickets.forEach((tk) => (tk.roundId = roundIdByKey[tk.round]));

    const value = {
      now: t,
      programId: deployment.programId,
      pool: {
        address: poolKey.toBase58(),
        stake: pool.stake.toNumber(),
        posterCutBps: pool.posterCutBps,
        roundSecs: pool.roundSecs,
        carry: pool.carry.toNumber(),
        roundsWithoutWin: pool.roundsWithoutWin,
        valveRounds: pool.valveRounds,
        priceWindowSecs: pool.priceWindowSecs,
        roundsPlayed: pool.lastClosed.eq(NONE) ? 0 : pool.lastClosed.toNumber() + 1,
        legs,
      },
      feeds: { SOL: PYTH.SOL.account.toBase58(), BTC: PYTH.BTC.account.toBase58() },
      prices: { SOL: prices[0], BTC: prices[1] },
      taking,
      running,
      recent,
      tickets,
    };
    cache = { at: Date.now(), value };
    return value;
  }

  async function mine(ownerStr) {
    const owner = new PublicKey(ownerStr);
    const ata = getAssociatedTokenAddressSync(mint, owner, true);
    const acc = await getAccount(connection, ata).catch(() => null);
    const tickets = await program.account.ticket.all([{ memcmp: { offset: 40, bytes: owner.toBase58() } }]);
    return { usdc: acc ? Number(acc.amount) : 0, hasTokenAccount: !!acc, openTickets: tickets.map(ticketView) };
  }

  async function state(owner) {
    const g = await global();
    return owner ? { ...g, me: await mine(owner) } : g;
  }

  /** Build an unsigned `enter` transaction with the relayer as fee payer. */
  async function prepare({ owner, roundId, picks, poster }) {
    const ownerKey = new PublicKey(owner);
    if (!Number.isInteger(picks) || picks < 0 || picks > 31) throw new Error("picks must be 0..31");
    const round = roundPda(poolKey, roundId);
    const ix = await program.methods
      .enter(picks, poster ? new PublicKey(poster) : PublicKey.default)
      .accountsPartial({
        pool: poolKey,
        round,
        ticket: ticketPda(round, ownerKey, picks),
        owner: ownerKey,
        payer: relayer,
        ownerToken: getAssociatedTokenAddressSync(mint, ownerKey, true),
        vault: vaultPda(poolKey),
        mint,
      })
      .instruction();
    const tx = new Transaction().add(priority(), ix);
    tx.feePayer = relayer;
    tx.recentBlockhash = (await connection.getLatestBlockhash("confirmed")).blockhash;
    return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  }

  return { state, prepare };
}

export { BN };
