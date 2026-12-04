// End-to-end check of the platform Worker against devnet, the way the app uses it: burner
// wallets with no SOL get play-USDC from the faucet and buy tickets through /prepare + /relay
// (one original pick, one tail of it, one other pick) in the next open round.
// Port of ops/smoke.mjs that goes only through the API (no Anchor, no ops key).
//
//   node scripts/smoke.mjs https://safecrack-staging.<account>.workers.dev
//   node scripts/smoke.mjs http://localhost:8787            (wrangler dev)
//
// Confirmations are read from $RPC_URL, else public devnet (fine from Node).
// Needs a funded hot key on the Worker (scripts/platform-hot-key.mjs). Exits non-zero on failure.
import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";

const BASE = (process.argv[2] ?? "http://localhost:8787").replace(/\/$/, "");
const API = `${BASE}/api/v1/game`;
const rpc = createSolanaRpc(process.env.RPC_URL || "https://api.devnet.solana.com");
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function call(path, body) {
  const r = await fetch(API + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${path}: ${r.status} ${j.error?.message ?? JSON.stringify(j)}`);
  return j;
}

async function confirm(signature) {
  for (let i = 0; i < 40; i++) {
    const { value } = await rpc.getSignatureStatuses([signature]).send();
    if (value[0]?.err) throw new Error(`${signature} failed: ${JSON.stringify(value[0].err)}`);
    if (value[0]?.confirmationStatus === "confirmed" || value[0]?.confirmationStatus === "finalized") return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${signature} not confirmed in 40 s`);
}

const health = await fetch(`${BASE}/api/v1/health`).then((r) => r.json());
const config = await call("/config");
log(`worker ${health.version}, relayer ${config.relayer}`);

const state = await call("/state");
const round = state.taking.find((r) => r.lock - state.now > 45);
if (!round) throw new Error("no round is taking tickets for the next 45 s; run again in a minute");
log(`round ${round.id} locks in ${round.lock - state.now}s, pot ${(state.pool.carry / 1e6).toFixed(2)} carry`);

async function buy(user, picks, poster) {
  const { tx } = await call("/prepare", { owner: user.address, roundId: round.id, picks, poster });
  const unsigned = getTransactionDecoder().decode(getBase64Encoder().encode(tx));
  // Same check the app makes before signing: only Safecrack and compute-budget instructions.
  const msg = getCompiledTransactionMessageDecoder().decode(unsigned.messageBytes);
  const programs = msg.instructions.map((ix) => msg.staticAccounts[ix.programAddressIndex]);
  if (!programs.every((p) => p === config.programId || p === COMPUTE_BUDGET)) throw new Error("unexpected transaction");
  const signed = await partiallySignTransaction([user.keyPair], unsigned);
  const { signature } = await call("/relay", { tx: getBase64EncodedWireTransaction(signed) });
  await confirm(signature);
  log(`ticket ${picks.toString(2).padStart(5, "0")} for ${user.address.slice(0, 6)}${poster ? " (tail)" : ""}`);
}

const [alice, bob, carol] = await Promise.all([generateKeyPairSigner(), generateKeyPairSigner(), generateKeyPairSigner()]);
for (const u of [alice, bob, carol]) {
  const { signature } = await call("/faucet", { owner: u.address });
  await confirm(signature);
}
log("faucet ok for 3 burner wallets (no SOL in any of them)");

await buy(alice, 0b10110);
await buy(bob, 0b10110, alice.address);
await buy(carol, 0b01001);

// The relayer must refuse anything that is not a ticket.
const { value: blockhash } = await rpc.getLatestBlockhash().send();
const bad = compileTransaction(
  pipe(
    createTransactionMessage({ version: "legacy" }),
    (m) => setTransactionMessageFeePayer(config.relayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions([getSetComputeUnitPriceInstruction({ microLamports: 20_000n })], m),
  ),
);
const refused = await call("/relay", { tx: getBase64EncodedWireTransaction(bad) }).then(() => false, () => true);
log("relayer refuses a non-ticket transaction:", refused);
if (!refused) throw new Error("relayer accepted a non-ticket transaction");

const mine = await call(`/state?owner=${alice.address}`);
const tickets = mine.me.openTickets.filter((t) => t.round && t.picks === 0b10110);
if (tickets.length !== 1) throw new Error("alice's ticket is not in /state");
log(`alice sees her ticket in /state; balance ${(mine.me.usdc / 1e6).toFixed(2)} play-USDC`);
console.log(JSON.stringify({ base: BASE, round: round.id, wallets: [alice, bob, carol].map((k) => k.address) }));
