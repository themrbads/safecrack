// Canary run for the chain-v2 program on devnet: a beginner pool (3 live
// calls, 2 switched off) with 5-minute rounds, run by this script instead of
// the Railway crank, plus a duel and a tournament end to end.
//
//   node canary.mjs              rounds 0-3 (rollover, win + claim, void, settle), duels, tournament claims (~25 min)
//   node canary.mjs reclaim      after the claim deadline: organizer takes back the rest
//
// Every step's signature and decoded events go to deployments/canary-devnet.json.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction,
} from "@solana/spl-token";
import anchor from "@anchor-lang/core";
import {
  BN, PYTH, LEG, ROOT, PROGRAM_ID, USDC, connect, opsKeypair, loadDeployment, saveDeployment,
  poolPda, vaultPda, roundPda, ticketPda, ticketsOfRound, label, send, now, log,
} from "./lib.mjs";
import { leaf, build } from "./merkle.mjs";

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

async function step(name, ixs, signers = []) {
  const sig = await send(provider, ixs, signers);
  const events = await eventsOf(sig);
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
const firstLock = Math.ceil((now() + 180) / 60) * 60;
const pool = poolPda(ops.publicKey, POOL_ID);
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

/** Retry record_price until a price inside the window lands (Pyth devnet updates every few seconds to a minute). */
async function recordPrice(id, phase) {
  const boundary = phase === 0 ? lockOf(id) : lockOf(id) + ROUND_SECS;
  await waitUntil(boundary + 1);
  while (now() <= boundary + WINDOW) {
    try {
      return await step(`round ${id}: ${phase === 0 ? "start" : "end"} price`, [await recordIx(id, phase)]);
    } catch (e) {
      if (errName(e) !== "NoValidPrice") log(`round ${id} price:`, errName(e));
      await sleep(8_000);
    }
  }
  throw new Error(`round ${id}: no price inside the window`);
}

async function payTickets(id) {
  const round = await program.account.round.fetch(roundKey(id));
  for (const { publicKey, account: t } of await ticketsOfRound(program, roundKey(id))) {
    await step(`round ${id}: claim ticket ${t.picks.toString(2).padStart(5, "0")}`, [
      await M.claim()
        .accountsPartial({
          pool, round: roundKey(id), ticket: publicKey, rentPayer: t.rentPayer, vault: vaultPda(pool), mint,
          ownerToken: ata(t.owner), posterToken: null,
        })
        .instruction(),
    ]);
  }
  return round;
}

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
    await recordPrice(id, 0);
    await recordPrice(id, 1);
    if (id > 0) await closed[id - 1].promise;
    await step(`round ${id}: settle`, [await M.settle().accountsPartial({ pool, round: roundKey(id) }).instruction()]);
  }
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
await step("tournament: create (2-minute window, claims open 1 hour)", [
  await M.createTournament(new BN(tId), new BN(now() - 60), new BN(tEnd), new BN(tEnd + 3600), Array.from(rulesHash))
    .accountsPartial({ organizer: ops.publicKey, tournament: tKey, vault: tVaultPda(tKey), mint })
    .instruction(),
]);
await step("tournament: sponsor funds 30", [
  await M.fundTournament(new BN(30 * USDC))
    .accountsPartial({ tournament: tKey, vault: tVaultPda(tKey), funder: ops.publicKey, funderToken: ata(ops.publicKey), mint })
    .instruction(),
]);
results.tournament = { address: tKey.toBase58(), vault: tVaultPda(tKey).toBase58(), id: tId, claimDeadline: tEnd + 3600 };
save();
const prizes = [[alice, 20 * USDC], [bob, 10 * USDC]];
const tree = build(prizes.map(([k, a]) => leaf(tKey, k.publicKey, a)));
const claimIx = (k, amount, proof) =>
  M.claimPrize(new BN(amount), proof.map((p) => Array.from(p)))
    .accountsPartial({ tournament: tKey, vault: tVaultPda(tKey), walletToken: ata(k.publicKey), receipt: receiptPda(tKey, k.publicKey), payer: ops.publicKey, mint })
    .instruction();
const postIx = () =>
  M.postTournamentRoot(Array.from(tree.root), new BN(30 * USDC)).accountsPartial({ tournament: tKey, vault: tVaultPda(tKey), organizer: ops.publicKey }).instruction();
await mustFail("tournament: post prizes before the window ends", [await postIx()], [], "TournamentNotEnded");
await waitUntil(tEnd + 2);
await step("tournament: organizer posts the merkle root", [await postIx()]);
await step("tournament: alice claims 20 with her proof", [await claimIx(alice, 20 * USDC, tree.proofs[0])]);
await mustFail("tournament: alice claims again", [await claimIx(alice, 20 * USDC, tree.proofs[0])], [], "AlreadyInUse");
await mustFail("tournament: carol claims with bob's proof", [await claimIx(carol, 10 * USDC, tree.proofs[1])], [], "BadProof");
await step("tournament: bob claims 10", [await claimIx(bob, 10 * USDC, tree.proofs[1])]);

// --- finish rounds, then the duel -------------------------------------------
await rounds;
await step("duel A: settle from round 1's result", [
  await M.settleDuel()
    .accountsPartial({ duel: duelA, round: r1, escrow: escrowPda(duelA), rentPayer: ops.publicKey, challengerToken: ata(alice.publicKey), opponentToken: ata(bob.publicKey), mint })
    .instruction(),
]);
const balances = {};
for (const [n, k] of Object.entries(players)) balances[n] = Number((await connection.getTokenAccountBalance(ata(k.publicKey))).value.amount) / USDC;
const vault = Number((await connection.getTokenAccountBalance(vaultPda(pool))).value.amount) / USDC;
const p = await program.account.pool.fetch(pool);
results.final = { balances, vault, carry: p.carry.toNumber() / USDC, vaultEqualsCarry: vault === p.carry.toNumber() / USDC };
save();
log("final", JSON.stringify(results.final));
process.exit(0);
