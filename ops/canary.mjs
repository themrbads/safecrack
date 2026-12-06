// Canary run for the chain-v2 program on devnet: a beginner pool (3 live
// calls, 2 switched off) with 5-minute rounds, run by this script instead of
// the Railway crank, plus a duel and a tournament end to end.
//
//   node canary.mjs              rounds 0-3 (rollover, win + claim, void, settle), duels, tournament claims (~25 min)
//   node canary.mjs reclaim      after the claim deadline: organizer takes back the rest
//   node canary.mjs followup     the follow-up fixes on the existing canary pool (~20 min)
//   node canary.mjs followup-recover <round id>  close an interrupted followup round and duel
//   node canary.mjs followup-reclaim   waits ~2 h: root after the posting grace, funding after the deadline, reclaim
//
// Every step's signature and decoded events go to deployments/canary-devnet.json.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction,
  createInitializeAccount3Instruction,
  ACCOUNT_SIZE,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import anchor from "@anchor-lang/core";
import {
  BN, PYTH, LEG, ROUND, NONE, ROOT, PROGRAM_ID, USDC, connect, opsKeypair, loadDeployment, saveDeployment,
  poolPda, vaultPda, roundPda, ticketPda, ticketsOfRound, label, send, now, log,
} from "./lib.mjs";
import { prizeTree, checkPrizeTree } from "./merkle.mjs";

// Pool 3 was a first try that stopped at its first ticket (rounds 0-1 left open, 10 play-USDC of
// sponsor money left in its vault).
const POOL_ID = Number(process.env.CANARY_POOL_ID ?? 4);
const ROUND_SECS = 300;
const WINDOW = 180;
const RESULTS = join(ROOT, "deployments/canary-devnet.json");

const ops = opsKeypair();
const { connection, provider, program } = connect(ops);
const d = loadDeployment();
const mint = new PublicKey(d.mint);
const parser = new anchor.EventParser(PROGRAM_ID, program.coder);
const results = existsSync(RESULTS) ? JSON.parse(readFileSync(RESULTS, "utf8")) : { steps: [] };
const save = () => writeFileSync(RESULTS, JSON.stringify(results, null, 2) + "\n");

const pda = (seeds) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
const u64 = (n) => new BN(n).toArrayLike(Buffer, "le", 8);
const duelPda = (round, challenger, id) => pda([Buffer.from("duel"), round.toBuffer(), challenger.toBuffer(), u64(id)]);
const escrowPda = (duel) => pda([Buffer.from("duel_escrow"), duel.toBuffer()]);
const tournamentPda = (organizer, id) => pda([Buffer.from("tournament"), organizer.toBuffer(), u64(id)]);
const tVaultPda = (t) => pda([Buffer.from("tournament_vault"), t.toBuffer()]);
const receiptPda = (t, wallet) => pda([Buffer.from("prize"), t.toBuffer(), wallet.toBuffer()]);
const ata = (owner) => getAssociatedTokenAddressSync(mint, owner, true);
// Payouts go only to the payee's ATA (ADR 0004 C), so a missing or closed one would
// block the whole settle, cancel or claim. Create it first; a no-op if it exists.
const payeeAtas = (...owners) => owners.map((o) => createAssociatedTokenAccountIdempotentInstruction(ops.publicKey, ata(o), o, mint));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitUntil = async (ts) => {
  while (now() < ts) await sleep(Math.min(10_000, (ts - now()) * 1000 + 200));
};
const logsOf = (e) => [...(e?.logs ?? e?.transactionLogs ?? []), e?.message ?? ""].join("\n");
const errName = (e) => logsOf(e).match(/Error Code: (\w+)/)?.[1] ?? (logsOf(e).includes("already in use") ? "AlreadyInUse" : e?.message);

async function eventsOf(sig) {
  for (let i = 0; i < 5; i++) {
    const tx = await connection.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (tx) return [...parser.parseLogs(tx.meta.logMessages)].map((e) => e.name);
    await sleep(1500);
  }
  return [];
}

const offline = (e) => /fetch failed|EAI_AGAIN|ECONNRESET|ETIMEDOUT|socket hang up/.test(`${e?.message} ${e?.cause?.code}`);

/** Retries a call while the network is down (devnet RPC or DNS blips killed two runs). */
async function retry(fn) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!offline(e) || i >= 12) throw e;
      log("network down, retrying in 10 s");
      await sleep(10_000);
    }
  }
}

async function step(name, ixs, signers = []) {
  const sig = await retry(() => send(provider, ixs, signers));
  const events = await retry(() => eventsOf(sig));
  results.steps.push({ name, sig, events, at: new Date().toISOString() });
  save();
  log(name, sig.slice(0, 16), events.join(" "));
  return sig;
}

async function mustFail(name, ixs, signers, expected) {
  try {
    await send(provider, ixs, signers);
  } catch (e) {
    const got = errName(e);
    results.steps.push({ name, rejected: got, expected });
    save();
    log(name, "rejected as", got);
    if (got !== expected) throw new Error(`${name}: expected ${expected}, got ${got}`);
    return;
  }
  throw new Error(`${name} should have failed`);
}

const M = program.methods;

const pool = poolPda(ops.publicKey, POOL_ID);
let firstLock; // set when the pool is created, or read back from it
const lockOf = (id) => firstLock + id * ROUND_SECS;
const roundKey = (id) => roundPda(pool, id);
const openIx = (id) =>
  M.openRound(new BN(id), new BN(0), new BN(0))
    .accountsPartial({ pool, round: roundKey(id), payer: ops.publicKey, authority: ops.publicKey })
    .instruction();
const enterIx = (id, k, picks) =>
  M.enter(picks, PublicKey.default)
    .accountsPartial({
      pool, round: roundKey(id), ticket: ticketPda(roundKey(id), k.publicKey, picks), owner: k.publicKey,
      payer: ops.publicKey, ownerToken: ata(k.publicKey), vault: vaultPda(pool), mint,
    })
    .instruction();
const recordIx = (id, phase) =>
  M.recordPrice(phase).accountsPartial({ pool, round: roundKey(id), feed0: PYTH.SOL.account, feed1: PYTH.BTC.account }).instruction();

const stored = (points) => points.slice(0, 2).every((p) => p.publishTs.toNumber() !== 0);

/** Retry record_price until both feeds have a price inside the window. One call can
 * store one feed and miss the other (Pyth devnet updates each feed on its own clock). */
async function recordPrice(id, phase) {
  const boundary = phase === 0 ? lockOf(id) : lockOf(id) + ROUND_SECS;
  await waitUntil(boundary + 1);
  while (now() <= boundary + WINDOW) {
    const r = await retry(() => program.account.round.fetch(roundKey(id)));
    if (stored(phase === 0 ? r.start : r.end)) return true;
    try {
      await step(`round ${id}: ${phase === 0 ? "start" : "end"} price`, [await recordIx(id, phase)]);
    } catch (e) {
      if (errName(e) !== "NoValidPrice") log(`round ${id} price:`, errName(e));
      await sleep(8_000);
    }
  }
  return false;
}

async function payTickets(id) {
  const round = await program.account.round.fetch(roundKey(id));
  for (const { publicKey, account: t } of await ticketsOfRound(program, roundKey(id))) {
    const name = `round ${id}: claim ticket ${t.picks.toString(2).padStart(5, "0")}`;
    try {
      await step(name, [
        await M.claim()
          .accountsPartial({
            pool, round: roundKey(id), ticket: publicKey, rentPayer: t.rentPayer, vault: vaultPda(pool), mint,
            ownerToken: ata(t.owner), posterToken: null,
          })
          .instruction(),
      ]);
    } catch (e) {
      // The Railway crank's sweep pays any finished round's tickets, canary pools included.
      if (errName(e) !== "AccountNotInitialized") throw e;
      results.steps.push({ name, paidBy: "crank sweep (ticket already closed)" });
      log(name, "already paid by the crank");
    }
  }
  return round;
}

/** Pay every ticket of a closed round, then note how the round ended. */
async function closeOut(id) {
  const r = await payTickets(id);
  const p = await program.account.pool.fetch(pool);
  results.rounds[id] = {
    address: roundKey(id).toBase58(),
    state: ["open", "settled", "void"][r.state],
    resultMask: r.resultMask.toString(2).padStart(5, "0"),
    tickets: r.tickets,
    pot: r.pot.toNumber() / USDC,
    winners: r.winners,
    share: r.share.toNumber() / USDC,
    carryAfter: p.carry.toNumber() / USDC,
  };
  save();
}

const duelAccounts = (duel, round, challenger, opponent) => ({
  duel, round, escrow: escrowPda(duel), rentPayer: ops.publicKey,
  challengerToken: ata(challenger), opponentToken: ata(opponent), mint,
});

/** Settle every duel in the results that is accepted and still open. */
async function settleOpenDuels() {
  for (const [name, address] of Object.entries(results.duels)) {
    const duel = new PublicKey(address);
    const state = await retry(() => program.account.duel.fetchNullable(duel));
    if (!state || state.state !== 1) continue; // closed already (settled or cancelled)
    const round = await retry(() => program.account.round.fetch(state.round));
    await step(`duel ${name}: settle (round ${round.id} ${round.state === ROUND.VOID ? "voided" : "settled"})`, [
      ...payeeAtas(state.challenger, state.opponent),
      await M.settleDuel().accountsPartial(duelAccounts(duel, state.round, state.challenger, state.opponent)).instruction(),
    ]);
  }
}

async function finalReport(players) {
  const balances = {};
  for (const [n, k] of Object.entries(players)) balances[n] = Number((await connection.getTokenAccountBalance(ata(new PublicKey(k)))).value.amount) / USDC;
  const vault = Number((await connection.getTokenAccountBalance(vaultPda(pool))).value.amount) / USDC;
  const p = await program.account.pool.fetch(pool);
  results.final = { balances, vault, carry: p.carry.toNumber() / USDC, vaultEqualsCarry: vault === p.carry.toNumber() / USDC };
  save();
  log("final", JSON.stringify(results.final));
}


if (process.argv[2] === "reclaim") {
  const t = new PublicKey(results.tournament.address);
  const state = await program.account.tournament.fetch(t);
  await waitUntil(state.claimDeadline.toNumber() + 2);
  await step("tournament: reclaim after the deadline", [
    await M.reclaimTournament()
      .accountsPartial({ tournament: t, vault: tVaultPda(t), organizer: ops.publicKey, organizerToken: ata(ops.publicKey), mint })
      .instruction(),
  ]);
  const after = await program.account.tournament.fetch(t);
  results.tournament.reclaimed = after.reclaimed;
  save();
  process.exit(0);
}

// After a resume died between settling its last round and the duels:
//   node canary.mjs finish <round id>...
if (process.argv[2] === "finish") {
  firstLock = (await retry(() => program.account.pool.fetch(pool))).firstLockTs.toNumber();
  for (const id of process.argv.slice(3).map(Number)) await retry(() => closeOut(id));
  await settleOpenDuels();
  await retry(() => finalReport(results.players));
  process.exit(0);
}

// A run that died part way. The players' keys are gone, but every step left is
// permissionless or signed by ops: close the open rounds in order (voiding those
// that missed a price window) and settle every duel still open. Then add two new
// rounds with new players: one ticket (likely a rollover) and every live
// combination (a sure winner) with a duel that settles on a real result.
// CANARY_KEYS=<file outside the repo> keeps the new players' keys for another resume.
if (process.argv[2] === "resume") {
  const ps = await retry(() => program.account.pool.fetch(pool));
  firstLock = ps.firstLockTs.toNumber();
  results.rounds ??= {};
  const [dave, erin] = [Keypair.generate(), Keypair.generate()];
  if (process.env.CANARY_KEYS) {
    const keys = { dave: [...dave.secretKey], erin: [...erin.secretKey] };
    writeFileSync(process.env.CANARY_KEYS, JSON.stringify(keys), { mode: 0o600 });
  }
  const ixs = [];
  for (const k of [dave, erin]) {
    ixs.push(createAssociatedTokenAccountIdempotentInstruction(ops.publicKey, ata(k.publicKey), k.publicKey, mint));
    ixs.push(createMintToInstruction(mint, ata(k.publicKey), ops.publicKey, 100 * USDC));
  }
  await step("resume: two new players get 100 play-USDC", ixs);
  const tag = Object.keys(results.players).length;
  results.players = { ...results.players, [`dave${tag}`]: dave.publicKey.toBase58(), [`erin${tag}`]: erin.publicKey.toBase58() };

  // The next rounds whose lock is at least 2.5 minutes away, so tickets fit before it.
  let x1 = ps.lastOpened.toNumber() + 1;
  while (lockOf(x1) < now() + 150) x1++;
  const x2 = x1 + 1;
  await step(`round ${x1}: open`, [await openIx(x1)]);
  await step(`round ${x1}: ticket 00101`, [await enterIx(x1, erin, 0b00101)], [erin]);
  await waitUntil(lockOf(x2) - 2 * ROUND_SECS + 5);
  await step(`round ${x2}: open`, [await openIx(x2)]);
  for (let picks = 0; picks < 8; picks++) await step(`round ${x2}: ticket ${picks.toString(2).padStart(5, "0")}`, [await enterIx(x2, dave, picks)], [dave]);
  await step(`round ${x2}: ticket 00110`, [await enterIx(x2, erin, 0b00110)], [erin]);
  const rx = roundKey(x2);
  const duelD = duelPda(rx, dave.publicKey, 1);
  await step(`duel ${tag}: dave challenges erin for 10 on round ${x2}, both link`, [
    await M.createDuel(new BN(1), new BN(10 * USDC), erin.publicKey)
      .accountsPartial({ pool, round: rx, duel: duelD, escrow: escrowPda(duelD), challenger: dave.publicKey, payer: ops.publicKey, challengerToken: ata(dave.publicKey), mint })
      .instruction(),
    await M.acceptDuel().accountsPartial({ duel: duelD, escrow: escrowPda(duelD), opponent: erin.publicKey, opponentToken: ata(erin.publicKey), mint }).instruction(),
    await M.linkDuelTicket().accountsPartial({ duel: duelD, round: rx, ticket: ticketPda(rx, dave.publicKey, 0b00111), player: dave.publicKey }).instruction(),
    await M.linkDuelTicket().accountsPartial({ duel: duelD, round: rx, ticket: ticketPda(rx, erin.publicKey, 0b00110), player: erin.publicKey }).instruction(),
  ], [dave, erin]);
  results.duels = { ...results.duels, [`D${tag}`]: duelD.toBase58() };
  save();

  // Every open round, oldest first: prices are recorded side by side, rounds close in order.
  const open = [];
  for (let id = ps.lastClosed.eq(NONE) ? 0 : ps.lastClosed.toNumber() + 1; id <= x2; id++) {
    const r = await retry(() => program.account.round.fetchNullable(roundKey(id)));
    if (r?.state === ROUND.OPEN) open.push(id);
  }
  const priced = open.map(async (id) => (await recordPrice(id, 0)) && (await recordPrice(id, 1)));
  for (const [i, id] of open.entries()) {
    if (await priced[i]) {
      await waitUntil(lockOf(id) + ROUND_SECS);
      await step(`round ${id}: settle`, [await M.settle().accountsPartial({ pool, round: roundKey(id) }).instruction()]);
    } else {
      const r = await retry(() => program.account.round.fetch(roundKey(id)));
      await waitUntil((stored(r.start) ? lockOf(id) + ROUND_SECS : lockOf(id)) + WINDOW + 2);
      await step(`round ${id}: void (${stored(r.start) ? "end" : "start"} price missed its window)`, [
        await M.voidRound().accountsPartial({ pool, round: roundKey(id), authority: ops.publicKey }).instruction(),
      ]);
    }
    await retry(() => closeOut(id));
  }

  await settleOpenDuels();
  await retry(() => finalReport(results.players));
  process.exit(0);
}

// The follow-up fixes on the existing canary pool, after the upgrade that carries them:
// a duel stake under 1 token is refused, each side links once, a side that never
// links gets both sides refunded, payouts refuse token accounts that aren't the
// owner's ATA, a root that would leave less than an hour to claim is refused, and
// the prize list must add up to prize_total before the root is posted.
// The carry cap is left to the LiteSVM test: hitting it here would park about
// 4.6 trillion play-USDC in the canary vault.
if (process.argv[2] === "followup") {
  const ps = await retry(() => program.account.pool.fetch(pool));
  firstLock = ps.firstLockTs.toNumber();
  results.rounds ??= {};
  const [fay, gus] = [Keypair.generate(), Keypair.generate()];
  const stray = Keypair.generate(); // a second fay token account, not at her ATA
  const ixs = [
    SystemProgram.createAccount({
      fromPubkey: ops.publicKey, newAccountPubkey: stray.publicKey, programId: TOKEN_PROGRAM_ID,
      lamports: await connection.getMinimumBalanceForRentExemption(ACCOUNT_SIZE), space: ACCOUNT_SIZE,
    }),
    createInitializeAccount3Instruction(stray.publicKey, mint, fay.publicKey),
  ];
  for (const k of [fay, gus]) {
    ixs.push(createAssociatedTokenAccountIdempotentInstruction(ops.publicKey, ata(k.publicKey), k.publicKey, mint));
    ixs.push(createMintToInstruction(mint, ata(k.publicKey), ops.publicKey, 100 * USDC));
  }
  await step("followup: fay and gus get 100 play-USDC; fay also gets a stray token account", ixs, [stray]);
  const tag = Object.keys(results.players).length;
  results.players = { ...results.players, [`fay${tag}`]: fay.publicKey.toBase58(), [`gus${tag}`]: gus.publicKey.toBase58() };
  results.followup = { stray: stray.publicKey.toBase58() };
  save();

  // --- tournaments with the shortest deadline allowed (an hour to post, an hour to
  // claim). T1 gets no root until followup-reclaim, past the posting grace, where it
  // is refused; T2 gets a checked prize list right after its window.
  const tEnd = now() + 120;
  const deadline = tEnd + 7200;
  const tIds = [now(), now() + 1];
  const [t1, t2] = tIds.map((id) => tournamentPda(ops.publicKey, id));
  const rulesHash = createHash("sha256").update("safecrack canary followup: fay 20, gus 10").digest();
  const createT = (t, id, end) =>
    M.createTournament(new BN(id), new BN(now() - 60), new BN(tEnd), new BN(end), Array.from(rulesHash))
      .accountsPartial({ organizer: ops.publicKey, tournament: t, vault: tVaultPda(t), mint })
      .instruction();
  await mustFail("tournament: a deadline under 2 h after the end is refused", [await createT(t1, tIds[0], deadline - 1)], [], "BadTournamentTimes");
  for (const [t, id, fund] of [[t1, tIds[0], 5], [t2, tIds[1], 30]]) {
    await step(`followup: tournament ${t === t1 ? "T1" : "T2"} created and funded ${fund}`, [
      await createT(t, id, deadline),
      await M.fundTournament(new BN(fund * USDC))
        .accountsPartial({ tournament: t, vault: tVaultPda(t), funder: ops.publicKey, funderToken: ata(ops.publicKey), mint })
        .instruction(),
    ]);
  }
  results.followup.tournaments = { T1: t1.toBase58(), T2: t2.toBase58(), end: tEnd, claimDeadline: deadline };
  save();

  // --- duel E on a fresh round: fay links, gus never does ---------------------------
  let x = ps.lastOpened.toNumber() + 1;
  while (lockOf(x) < now() + 150) x++;
  const rx = roundKey(x);
  await step(`round ${x}: open`, [await openIx(x)]);
  await step(`round ${x}: fay 00101 and 00011, gus 00110`, [
    await enterIx(x, fay, 0b00101), await enterIx(x, fay, 0b00011), await enterIx(x, gus, 0b00110),
  ], [fay, gus]);
  const createE = (stake) => {
    const duel = duelPda(rx, fay.publicKey, 1);
    return M.createDuel(new BN(1), new BN(stake), gus.publicKey)
      .accountsPartial({ pool, round: rx, duel, escrow: escrowPda(duel), challenger: fay.publicKey, payer: ops.publicKey, challengerToken: ata(fay.publicKey), mint })
      .instruction();
  };
  await mustFail("duel E: a stake of 0.5 is refused", [await createE(USDC / 2)], [fay], "StakeTooSmall");
  const duelE = duelPda(rx, fay.publicKey, 1);
  const linkE = (picks) => M.linkDuelTicket().accountsPartial({ duel: duelE, round: rx, ticket: ticketPda(rx, fay.publicKey, picks), player: fay.publicKey }).instruction();
  await step("duel E: fay challenges gus for 10, gus accepts, fay links 00101", [
    await createE(10 * USDC),
    await M.acceptDuel().accountsPartial({ duel: duelE, escrow: escrowPda(duelE), opponent: gus.publicKey, opponentToken: ata(gus.publicKey), mint }).instruction(),
    await linkE(0b00101),
  ], [fay, gus]);
  await mustFail("duel E: fay tries to relink to 00011", [await linkE(0b00011)], [fay], "AlreadyLinked");
  results.duels = { ...results.duels, [`E${tag}`]: duelE.toBase58() };
  save();

  // --- T1 and T2 after the window ------------------------------------------------
  await waitUntil(tEnd + 2);
  const prizes = [{ wallet: fay.publicKey, amount: 20 * USDC }, { wallet: gus.publicKey, amount: 10 * USDC }];
  const tree = prizeTree(t2, prizes);
  const postIx = (t, total) =>
    M.postTournamentRoot(Array.from(tree.root), new BN(total)).accountsPartial({ tournament: t, vault: tVaultPda(t), organizer: ops.publicKey }).instruction();
  let refused = "";
  try {
    checkPrizeTree(t2, prizes, tree, 25 * USDC);
  } catch (e) {
    refused = e.message;
  }
  if (!refused) throw new Error("checkPrizeTree accepted a wrong total");
  results.steps.push({ name: "tournament T2: script refuses to post a total of 25 for a list adding to 30", rejected: refused });
  checkPrizeTree(t2, prizes, tree, 30 * USDC);
  await step("tournament T2: root posted (list checked: 20 + 10 = 30)", [await postIx(t2, 30 * USDC)]);
  const claimIx = (k, to, amount, proof) =>
    M.claimPrize(new BN(amount), proof.map((p) => Array.from(p)))
      .accountsPartial({ tournament: t2, vault: tVaultPda(t2), walletToken: to, receipt: receiptPda(t2, k.publicKey), payer: ops.publicKey, mint })
      .instruction();
  await mustFail("tournament T2: fay's prize to her stray token account", [await claimIx(fay, stray.publicKey, 20 * USDC, tree.proofs[0])], [], "NotAssociatedTokenAccount");
  await step("tournament T2: fay and gus claim to their ATAs", [
    ...payeeAtas(fay.publicKey, gus.publicKey),
    await claimIx(fay, ata(fay.publicKey), 20 * USDC, tree.proofs[0]),
    await claimIx(gus, ata(gus.publicKey), 10 * USDC, tree.proofs[1]),
  ]);

  // --- close round x, then duel E ---------------------------------------------------
  if ((await recordPrice(x, 0)) && (await recordPrice(x, 1))) {
    await waitUntil(lockOf(x) + ROUND_SECS);
    await step(`round ${x}: settle`, [await M.settle().accountsPartial({ pool, round: rx }).instruction()]);
  } else {
    const r = await retry(() => program.account.round.fetch(rx));
    await waitUntil((stored(r.start) ? lockOf(x) + ROUND_SECS : lockOf(x)) + WINDOW + 2);
    await step(`round ${x}: void (a price missed its window)`, [await M.voidRound().accountsPartial({ pool, round: rx, authority: ops.publicKey }).instruction()]);
  }
  await retry(() => closeOut(x));
  const accountsE = duelAccounts(duelE, rx, fay.publicKey, gus.publicKey);
  await mustFail("duel E: settle paying fay's stray token account", [
    await M.settleDuel().accountsPartial({ ...accountsE, challengerToken: stray.publicKey }).instruction(),
  ], [], "NotAssociatedTokenAccount");
  const bal = async (k) => Number((await connection.getTokenAccountBalance(ata(k.publicKey))).value.amount);
  const before = [await bal(fay), await bal(gus)];
  await step(`duel E: settle (round ${x} ${results.rounds[x].state}), gus never linked`, [
    ...payeeAtas(fay.publicKey, gus.publicKey),
    await M.settleDuel().accountsPartial(accountsE).instruction(),
  ]);
  const back = [(await bal(fay)) - before[0], (await bal(gus)) - before[1]].map((v) => v / USDC);
  results.followup.duelE = { refunded: back, bothRefunded: back[0] === 10 && back[1] === 10 };
  save();
  if (!results.followup.duelE.bothRefunded) throw new Error(`duel E paid ${back}, expected 10 back to each side`);
  await retry(() => finalReport(results.players));
  process.exit(0);
}

// Recover one interrupted follow-up. The test wallets' private keys are not needed.
if (process.argv[2] === "followup-recover") {
  const id = Number(process.argv[3]);
  if (!Number.isSafeInteger(id) || id < 0) throw new Error("a canary round id is required");
  const round = roundKey(id);
  const duelEntry = Object.entries(results.duels).filter(([name]) => name.startsWith("E")).at(-1);
  if (!duelEntry || !results.followup?.stray) throw new Error("no interrupted follow-up found");
  const [name, address] = duelEntry;
  const duel = new PublicKey(address);
  const state = await retry(() => program.account.duel.fetch(duel));
  if (!state.round.equals(round)) throw new Error("round does not belong to the interrupted duel");
  const r = await retry(() => program.account.round.fetch(round));
  if (r.state === ROUND.OPEN) {
    const action = stored(r.start) && stored(r.end)
      ? await M.settle().accountsPartial({ pool, round }).instruction()
      : await M.voidRound().accountsPartial({ pool, round, authority: ops.publicKey }).instruction();
    await step(`round ${id}: close interrupted canary`, [action]);
  }
  await retry(() => closeOut(id));
  if (state.state === 1) {
    const accounts = duelAccounts(duel, round, state.challenger, state.opponent);
    await mustFail("duel E: settle paying fay's stray token account", [
      await M.settleDuel().accountsPartial({
        ...accounts, challengerToken: new PublicKey(results.followup.stray),
      }).instruction(),
    ], [], "NotAssociatedTokenAccount");
    const balance = async (wallet) => BigInt((await connection.getTokenAccountBalance(ata(wallet))).value.amount);
    const wallets = [state.challenger, state.opponent];
    const before = await Promise.all(wallets.map(balance));
    const sig = await step(`duel ${name}: refund both sides after interrupted canary`, [
      ...payeeAtas(...wallets), await M.settleDuel().accountsPartial(accounts).instruction(),
    ]);
    const after = await Promise.all(wallets.map(balance));
    const refunded = after.map((amount, i) => Number(amount - before[i]) / USDC);
    const bothRefunded = refunded.every((amount) => amount === 10);
    results.followup.duelE = { sig, refunded, bothRefunded };
    save();
    if (!bothRefunded) throw new Error(`expected two 10 play-USDC refunds, got ${refunded}`);
  }
  await retry(() => finalReport(results.players));
  process.exit(0);
}

// Start it any time after `followup`; it waits. Past T1's posting grace (1 h after the
// end) its root is refused; past the deadline (2 h) funding is refused and the
// organizer takes back T1's 5 (no root) and T2's leftovers (none).
if (process.argv[2] === "followup-reclaim") {
  const { T1, T2, end, claimDeadline } = results.followup.tournaments;
  const [t1, t2] = [new PublicKey(T1), new PublicKey(T2)];
  await waitUntil(end + 3600 + 30);
  const root = Array.from(createHash("sha256").update("any root").digest());
  const first = await retry(() => program.account.tournament.fetch(t1));
  if (!first.reclaimed) {
    const expired = now() > claimDeadline;
    await mustFail(expired ? "tournament T1: root refused after the deadline" : "tournament T1: root refused after the posting grace", [
      await M.postTournamentRoot(root, new BN(5 * USDC)).accountsPartial({ tournament: t1, vault: tVaultPda(t1), organizer: ops.publicKey }).instruction(),
    ], [], expired ? "ClaimsClosed" : "ClaimWindowTooShort");
  }
  await waitUntil(claimDeadline + 2);
  const fundT1 = async () =>
    M.fundTournament(new BN(USDC)).accountsPartial({ tournament: t1, vault: tVaultPda(t1), funder: ops.publicKey, funderToken: ata(ops.publicKey), mint }).instruction();
  if (!first.reclaimed) {
    await mustFail("tournament T1: funding after the deadline", [await fundT1()], [], "ClaimsClosed");
  }
  const reclaimIx = (t) =>
    M.reclaimTournament().accountsPartial({ tournament: t, vault: tVaultPda(t), organizer: ops.publicKey, organizerToken: ata(ops.publicKey), mint }).instruction();
  for (const [label, tournament] of [["T1", t1], ["T2", t2]]) {
    const current = await retry(() => program.account.tournament.fetch(tournament));
    if (current.reclaimed) continue;
    const balance = await connection.getTokenAccountBalance(tVaultPda(tournament));
    const returned = Number(balance.value.amount) / USDC;
    await step(`tournament ${label}: reclaim ${returned} play-USDC and close its vault`, [await reclaimIx(tournament)]);
    if (await connection.getAccountInfo(tVaultPda(tournament))) throw new Error(`${label} vault is still open`);
  }
  process.exit(0);
}

if (d.canaryPool?.poolId === POOL_ID) throw new Error(`canary pool ${POOL_ID} already exists; set CANARY_POOL_ID`);

// --- wallets and play-USDC -------------------------------------------------
const [alice, bob, carol] = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
const players = { alice, bob, carol };
const setupIxs = [];
for (const k of [alice, bob, carol, ops]) {
  setupIxs.push(createAssociatedTokenAccountIdempotentInstruction(ops.publicKey, ata(k.publicKey), k.publicKey, mint));
  setupIxs.push(createMintToInstruction(mint, ata(k.publicKey), ops.publicKey, 200 * USDC));
}
await step("setup: three players and the sponsor get 200 play-USDC", setupIxs);
results.players = Object.fromEntries(Object.entries(players).map(([n, k]) => [n, k.publicKey.toBase58()]));

// --- the beginner pool -----------------------------------------------------
const leg = (kind, a, b, bps, text) => ({ kind, a, b, bps, label: label(text) });
firstLock = Math.ceil((now() + 180) / 60) * 60;
await step("create beginner canary pool (3 live calls, 2 off, 5-minute rounds)", [
  await M.createPool({
    poolId: POOL_ID,
    kind: 0,
    stake: new BN(5 * USDC),
    posterCutBps: 500,
    roundSecs: ROUND_SECS,
    priceWindowSecs: WINDOW,
    maxConfBps: 50,
    valveRounds: 0,
    nFeeds: 2,
    feedIds: [Array.from(Buffer.from(PYTH.SOL.feedId, "hex")), Array.from(Buffer.from(PYTH.BTC.feedId, "hex"))],
    feedAccounts: [PYTH.SOL.account, PYTH.BTC.account],
    legs: [
      leg(LEG.UP, 0, 0, 0, "SOL ends higher"),
      leg(LEG.UP, 1, 0, 0, "BTC ends higher"),
      leg(LEG.BEATS, 0, 1, 0, "SOL beats BTC"),
      leg(4, 0, 0, 0, ""),
      leg(4, 0, 0, 0, ""),
    ],
    resolver: PublicKey.default,
    firstLockTs: new BN(firstLock),
  })
    .accountsPartial({ creator: ops.publicKey, pool, mint, vault: vaultPda(pool) })
    .instruction(),
]);
d.canaryPool = { address: pool.toBase58(), vault: vaultPda(pool).toBase58(), poolId: POOL_ID, roundSecs: ROUND_SECS, legsOff: [3, 4] };
saveDeployment(d);
results.pool = d.canaryPool;
save();

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}
const closed = [0, 1, 2, 3].map(deferred);
results.rounds = {};

/** Open, take tickets, then settle (or void if `void_`), in order, and pay every ticket. */
async function lifecycle(id, buyers, { void_ = false } = {}) {
  await waitUntil(lockOf(id) - 2 * ROUND_SECS + 5);
  await step(`round ${id}: open`, [await openIx(id)]);
  for (const [k, picks] of buyers) await step(`round ${id}: ticket ${picks.toString(2).padStart(5, "0")}`, [await enterIx(id, k, picks)], [k]);
  if (void_) {
    await waitUntil(lockOf(id) + WINDOW + 2);
    if (id > 0) await closed[id - 1].promise;
    await step(`round ${id}: void (start price never recorded)`, [
      await M.voidRound().accountsPartial({ pool, round: roundKey(id), authority: ops.publicKey }).instruction(),
    ]);
  } else {
    const ok = (await recordPrice(id, 0)) && (await recordPrice(id, 1));
    if (id > 0) await closed[id - 1].promise;
    if (ok) await step(`round ${id}: settle`, [await M.settle().accountsPartial({ pool, round: roundKey(id) }).instruction()]);
    else {
      await waitUntil(lockOf(id) + ROUND_SECS + WINDOW + 2);
      await step(`round ${id}: void (a price never landed)`, [await M.voidRound().accountsPartial({ pool, round: roundKey(id), authority: ops.publicKey }).instruction()]);
    }
  }
  await closeOut(id);
  closed[id].resolve();
}

// Guards on the live program, before any money moves.
await mustFail("beginner pool: a yes pick on a switched-off call", [await openIx(0), await enterIx(0, alice, 0b01001)], [alice], "BadPicks");
await mustFail(
  "fund_pot of zero",
  [await M.fundPot(new BN(0)).accountsPartial({ pool, funder: ops.publicKey, funderToken: ata(ops.publicKey), vault: vaultPda(pool), mint }).instruction()],
  [],
  "ZeroAmount",
);
await step("sponsor: fund_pot 10 play-USDC", [
  await M.fundPot(new BN(10 * USDC)).accountsPartial({ pool, funder: ops.publicKey, funderToken: ata(ops.publicKey), vault: vaultPda(pool), mint }).instruction(),
]);

// Round 0: two tickets, likely no perfect ticket -> rollover.
// Round 1: carol covers all 8 live combinations -> a guaranteed winner and claims. Duels run here.
// Round 2: alice's ticket, start price deliberately never recorded -> void and refund.
// Round 3: bob's ticket, a normal settle.
const all8 = [0, 1, 2, 3, 4, 5, 6, 7].map((p) => [carol, p]);
const rounds = Promise.all([
  lifecycle(0, [[alice, 0b00011], [bob, 0b00100]]),
  lifecycle(1, [...all8, [alice, 0b00101], [bob, 0b00010]]),
  lifecycle(2, [[alice, 0b00111]], { void_: true }),
  lifecycle(3, [[bob, 0b00001]]),
]);

// --- duels on round 1 -------------------------------------------------------
await waitUntil(lockOf(1) - 2 * ROUND_SECS + 30); // round 1 open and tickets in
while (!(await connection.getAccountInfo(ticketPda(roundKey(1), bob.publicKey, 0b00010)))) await sleep(3_000);
const r1 = roundKey(1);
const duelA = duelPda(r1, alice.publicKey, 1);
const duelB = duelPda(r1, alice.publicKey, 2);
const createDuel = (id, opponent) =>
  M.createDuel(new BN(id), new BN(10 * USDC), opponent)
    .accountsPartial({
      pool, round: r1, duel: duelPda(r1, alice.publicKey, id), escrow: escrowPda(duelPda(r1, alice.publicKey, id)),
      challenger: alice.publicKey, payer: ops.publicKey, challengerToken: ata(alice.publicKey), mint,
    })
    .instruction();
const link = (duel, k, picks) =>
  M.linkDuelTicket().accountsPartial({ duel, round: r1, ticket: ticketPda(r1, k.publicKey, picks), player: k.publicKey }).instruction();
await step("duel A: alice challenges bob for 10 on round 1", [await createDuel(1, bob.publicKey)], [alice]);
await mustFail(
  "duel A: carol tries to accept a duel offered to bob",
  [await M.acceptDuel().accountsPartial({ duel: duelA, escrow: escrowPda(duelA), opponent: carol.publicKey, opponentToken: ata(carol.publicKey), mint }).instruction()],
  [carol],
  "NotInvited",
);
await step("duel A: bob accepts", [
  await M.acceptDuel().accountsPartial({ duel: duelA, escrow: escrowPda(duelA), opponent: bob.publicKey, opponentToken: ata(bob.publicKey), mint }).instruction(),
], [bob]);
await step("duel A: both link their round 1 tickets", [await link(duelA, alice, 0b00101), await link(duelA, bob, 0b00010)], [alice, bob]);
await step("duel B: alice opens a duel to anyone", [await createDuel(2, PublicKey.default)], [alice]);
await step("duel B: alice cancels it before the lock", [
  ...payeeAtas(alice.publicKey),
  await M.cancelDuel()
    .accountsPartial({ duel: duelB, escrow: escrowPda(duelB), rentPayer: ops.publicKey, challengerToken: ata(alice.publicKey), mint, authority: alice.publicKey })
    .instruction(),
], [alice]);
results.duels = { A: duelA.toBase58(), B: duelB.toBase58() };

// --- tournament --------------------------------------------------------------
const tId = now();
const tKey = tournamentPda(ops.publicKey, tId);
const tEnd = now() + 120;
const rulesHash = createHash("sha256").update("safecrack canary: fixed prizes alice 20, bob 10").digest();
await step("tournament: create (2-minute window, claims close 2 hours after it)", [
  await M.createTournament(new BN(tId), new BN(now() - 60), new BN(tEnd), new BN(tEnd + 7200), Array.from(rulesHash))
    .accountsPartial({ organizer: ops.publicKey, tournament: tKey, vault: tVaultPda(tKey), mint })
    .instruction(),
]);
await step("tournament: sponsor funds 30", [
  await M.fundTournament(new BN(30 * USDC))
    .accountsPartial({ tournament: tKey, vault: tVaultPda(tKey), funder: ops.publicKey, funderToken: ata(ops.publicKey), mint })
    .instruction(),
]);
results.tournament = { address: tKey.toBase58(), vault: tVaultPda(tKey).toBase58(), id: tId, claimDeadline: tEnd + 7200 };
save();
const prizes = [{ wallet: alice.publicKey, amount: 20 * USDC }, { wallet: bob.publicKey, amount: 10 * USDC }];
const tree = prizeTree(tKey, prizes);
checkPrizeTree(tKey, prizes, tree, 30 * USDC);
const claimIx = (k, amount, proof) =>
  M.claimPrize(new BN(amount), proof.map((p) => Array.from(p)))
    .accountsPartial({ tournament: tKey, vault: tVaultPda(tKey), walletToken: ata(k.publicKey), receipt: receiptPda(tKey, k.publicKey), payer: ops.publicKey, mint })
    .instruction();
const postIx = () =>
  M.postTournamentRoot(Array.from(tree.root), new BN(30 * USDC)).accountsPartial({ tournament: tKey, vault: tVaultPda(tKey), organizer: ops.publicKey }).instruction();
await mustFail("tournament: post prizes before the window ends", [await postIx()], [], "TournamentNotEnded");
await waitUntil(tEnd + 2);
await step("tournament: organizer posts the merkle root", [await postIx()]);
await step("tournament: alice claims 20 with her proof", [...payeeAtas(alice.publicKey), await claimIx(alice, 20 * USDC, tree.proofs[0])]);
await mustFail("tournament: alice claims again", [await claimIx(alice, 20 * USDC, tree.proofs[0])], [], "AlreadyInUse");
await mustFail("tournament: carol claims with bob's proof", [await claimIx(carol, 10 * USDC, tree.proofs[1])], [], "BadProof");
await step("tournament: bob claims 10", [...payeeAtas(bob.publicKey), await claimIx(bob, 10 * USDC, tree.proofs[1])]);

// --- finish rounds, then the duel -------------------------------------------
await rounds;
await step("duel A: settle from round 1's result", [
  ...payeeAtas(alice.publicKey, bob.publicKey),
  await M.settleDuel().accountsPartial(duelAccounts(duelA, r1, alice.publicKey, bob.publicKey)).instruction(),
]);
await finalReport(results.players);
process.exit(0);
