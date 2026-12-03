// End-to-end check against devnet through the faucet + relayer, the way the
// phone app does it: burner wallets with no SOL get play-USDC and buy tickets
// (one original pick, one tail of it, one other pick) in the next open round.
//
//   node server.mjs &   then   node smoke.mjs [server-url]

import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { BN, connect, loadDeployment, roundPda, ticketPda, vaultPda, opsKeypair, priority, now, log } from "./lib.mjs";

const SERVER = process.argv[2] ?? "http://localhost:8787";
const d = loadDeployment();
const mint = new PublicKey(d.mint);
const poolKey = new PublicKey(d.cryptoPool.address);
const { connection, program } = connect(opsKeypair());

async function post(path, body) {
  const r = await fetch(SERVER + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path}: ${j.error}`);
  return j;
}

const pool = await program.account.pool.fetch(poolKey);
const t = now();
const first = pool.firstLockTs.toNumber();
let id = t < first ? 0 : Math.floor((t - first) / pool.roundSecs) + 1;
const round = roundPda(poolKey, id);
const r = await program.account.round.fetch(round);
log(`round ${id} locks in ${r.lockTs.toNumber() - t}s`);

async function enter(user, picks, poster) {
  const ix = await program.methods
    .enter(picks, poster ?? PublicKey.default)
    .accountsPartial({
      pool: poolKey,
      round,
      ticket: ticketPda(round, user.publicKey, picks),
      owner: user.publicKey,
      payer: new PublicKey(d.ops),
      ownerToken: getAssociatedTokenAddressSync(mint, user.publicKey),
      vault: vaultPda(poolKey),
      mint,
    })
    .instruction();
  const tx = new Transaction().add(priority(), ix);
  tx.feePayer = new PublicKey(d.ops);
  tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
  tx.partialSign(user);
  const { signature } = await post("/relay", { tx: tx.serialize({ requireAllSignatures: false }).toString("base64") });
  await connection.confirmTransaction(signature, "confirmed");
  log(`ticket ${picks.toString(2).padStart(5, "0")} for ${user.publicKey.toBase58().slice(0, 6)}${poster ? " (tail)" : ""}`);
}

const [alice, bob, carol] = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
for (const u of [alice, bob, carol]) {
  const { signature } = await post("/faucet", { owner: u.publicKey.toBase58() });
  await connection.confirmTransaction(signature, "confirmed");
}
log("faucet ok for 3 burner wallets (no SOL in any of them)");

await enter(alice, 0b10110);
await enter(bob, 0b10110, alice.publicKey);
await enter(carol, 0b01001);

// The relayer must refuse anything that is not a ticket.
const bad = new Transaction().add(priority());
bad.feePayer = new PublicKey(d.ops);
bad.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
const refused = await post("/relay", { tx: bad.serialize({ requireAllSignatures: false }).toString("base64") }).then(() => false, () => true);
log("relayer refuses a non-ticket transaction:", refused);

const after = await program.account.round.fetch(round);
log(`round ${id}: ${after.tickets} tickets, stakes ${after.stakes.toNumber() / 1e6} play-USDC`);
console.log(JSON.stringify({ round: id, wallets: [alice, bob, carol].map((k) => k.publicKey.toBase58()) }));
process.exit(0);
