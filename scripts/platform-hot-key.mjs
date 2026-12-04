// Create and fund the platform hot key (docs/adr/0002-platform-core.md, decision 3).
//
// The hot key pays fees and ticket rent for relayed tickets and holds the faucet's play-USDC.
// It is NOT the crank's ops key: it can't mint, open rounds or settle. This script, run on a
// machine that has the ops key, (1) creates ~/.config/solana/safecrack-platform-hot.json if it is
// missing, (2) sends it devnet SOL from the ops key, (3) creates its play-USDC account and mints
// play-USDC into it (the ops key is the mint authority). Run it again any time to top up.
//
//   node scripts/platform-hot-key.mjs [--sol 0.25] [--usdc 20000]
//   then: npx wrangler secret put HOT_KEY --env staging < ~/.config/solana/safecrack-platform-hot.json
//
// RPC: $RPC_URL, else public devnet (fine from Node; only Workers are blocked there).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  getCreateAssociatedTokenIdempotentInstruction,
  getMintToInstruction,
  findAssociatedTokenPda,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const SOL = arg("sol", 0.25);
const USDC = arg("usdc", 20_000);
const deployment = JSON.parse(readFileSync(new URL("../deployments/devnet.json", import.meta.url), "utf8"));
const MINT = address(deployment.mint);
const dir = join(homedir(), ".config", "solana");
const HOT_FILE = join(dir, "safecrack-platform-hot.json");
const opsFile = ["safecrack-ops.json", "potshot-ops.json"].map((f) => join(dir, f)).find(existsSync);
if (!opsFile) throw new Error("ops key not found in ~/.config/solana");

const loadSigner = (file) => createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(file, "utf8"))));

async function newKeyFile(file) {
  const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const bytes = [...Buffer.from(jwk.d, "base64url"), ...Buffer.from(jwk.x, "base64url")];
  writeFileSync(file, JSON.stringify(bytes), { mode: 0o600 });
  console.log(`created ${file}`);
}

if (!existsSync(HOT_FILE)) await newKeyFile(HOT_FILE);
const ops = await loadSigner(opsFile);
const hot = await loadSigner(HOT_FILE);
const rpc = createSolanaRpc(process.env.RPC_URL || "https://api.devnet.solana.com");
const [hotAta] = await findAssociatedTokenPda({ mint: MINT, owner: hot.address, tokenProgram: TOKEN_PROGRAM_ADDRESS });

const lamports = BigInt(Math.round(SOL * 1e9));
const transferSol = {
  programAddress: address("11111111111111111111111111111111"),
  accounts: [
    { address: ops.address, role: AccountRole.WRITABLE_SIGNER },
    { address: hot.address, role: AccountRole.WRITABLE },
  ],
  data: (() => {
    const d = new Uint8Array(12);
    const v = new DataView(d.buffer);
    v.setUint32(0, 2, true); // SystemInstruction::Transfer
    v.setBigUint64(4, lamports, true);
    return d;
  })(),
};

const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
const message = pipe(
  createTransactionMessage({ version: "legacy" }),
  (m) => setTransactionMessageFeePayerSigner(ops, m),
  (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
  (m) =>
    appendTransactionMessageInstructions(
      [
        ...(lamports > 0n ? [transferSol] : []),
        getCreateAssociatedTokenIdempotentInstruction({ payer: ops, ata: hotAta, owner: hot.address, mint: MINT }),
        ...(USDC > 0
          ? [getMintToInstruction({ mint: MINT, token: hotAta, mintAuthority: ops, amount: BigInt(USDC) * 1_000_000n })]
          : []),
      ],
      m,
    ),
);
const signed = await signTransactionMessageWithSigners(message);
await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64" }).send();
const signature = getSignatureFromTransaction(signed);
for (let i = 0; i < 30; i++) {
  const { value } = await rpc.getSignatureStatuses([signature]).send();
  if (value[0]?.err) throw new Error(`failed: ${JSON.stringify(value[0].err)}`);
  if (value[0]?.confirmationStatus === "confirmed" || value[0]?.confirmationStatus === "finalized") break;
  await new Promise((r) => setTimeout(r, 1000));
}
const { value: sol } = await rpc.getBalance(hot.address).send();
const { value: usdc } = await rpc.getTokenAccountBalance(hotAta).send();
console.log(
  JSON.stringify({ hotKey: hot.address, faucetAccount: hotAta, sol: Number(sol) / 1e9, playUsdc: usdc.uiAmountString, signature }),
);
