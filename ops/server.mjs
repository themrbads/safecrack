// Faucet + fee relayer for the phone app, so testers never need SOL.
//
//   GET  /config          program, mint, pool and ops addresses
//   GET  /state[?owner=]  pot, rounds, live prices, tailable tickets, your balance
//   POST /prepare {owner, roundId, picks, poster?}  unsigned ticket transaction
//   POST /faucet {owner}  creates the owner's play-USDC account and sends 50 play-USDC
//   POST /relay  {tx}     co-signs a Safecrack `enter` transaction as fee payer and sends it
//   POST /feedback {owner, rounds, answer}  one tester answer, kept in logs/feedback.jsonl
//
//   PORT=8787 node server.mjs

import { createServer } from "node:http";
import { appendFileSync } from "node:fs";
import { PublicKey, Transaction, ComputeBudgetProgram } from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction,
  getAccount,
} from "@solana/spl-token";
import { IDL, PROGRAM_ID, USDC, connect, opsKeypair, loadDeployment, send, log } from "./lib.mjs";
import { makeState } from "./state.mjs";

const PORT = Number(process.env.PORT ?? 8787);
const FAUCET_AMOUNT = 50 * USDC;
const FAUCET_MAX_BALANCE = 25 * USDC; // only top up wallets that are running low
const FAUCET_COOLDOWN_MS = 10 * 60_000;
const RELAY_PER_MINUTE = 6;

const ops = opsKeypair();
const { connection, provider, program } = connect(ops);
const d = loadDeployment();
const mint = new PublicKey(d.mint);
const pools = new Set([d.cryptoPool.address, d.sportsPool.address]);
const reads = makeState({ connection, program, deployment: d, relayer: ops.publicKey });

const ENTER_DISC = Buffer.from(IDL.instructions.find((i) => i.name === "enter").discriminator);
// Account order of `enter` in the IDL: pool, round, ticket, owner, payer, ...
const ENTER_ACCOUNTS = IDL.instructions.find((i) => i.name === "enter").accounts.map((a) => a.name);
const IDX = Object.fromEntries(ENTER_ACCOUNTS.map((n, i) => [n, i]));

const lastFaucet = new Map();
const relayHits = new Map();

function json(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type",
  });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 4096) throw new Error("body too large");
  }
  return JSON.parse(raw || "{}");
}

function rateLimited(map, key, limit, windowMs) {
  const t = Date.now();
  const hits = (map.get(key) ?? []).filter((x) => t - x < windowMs);
  hits.push(t);
  map.set(key, hits);
  return hits.length > limit;
}

async function faucet(ownerStr) {
  const owner = new PublicKey(ownerStr);
  const last = lastFaucet.get(ownerStr) ?? 0;
  if (Date.now() - last < FAUCET_COOLDOWN_MS) return { status: 429, body: { error: "Try again in a few minutes" } };
  const ata = getAssociatedTokenAddressSync(mint, owner, true);
  const existing = await getAccount(connection, ata).catch(() => null);
  if (existing && existing.amount >= BigInt(FAUCET_MAX_BALANCE))
    return { status: 400, body: { error: "You still have play-USDC" } };
  lastFaucet.set(ownerStr, Date.now());
  const sig = await send(provider, [
    createAssociatedTokenAccountIdempotentInstruction(ops.publicKey, ata, owner, mint),
    createMintToInstruction(mint, ata, ops.publicKey, FAUCET_AMOUNT),
  ]);
  log("faucet", ownerStr.slice(0, 6), sig.slice(0, 12));
  return { status: 200, body: { signature: sig, amount: FAUCET_AMOUNT } };
}

/** Accept only: optional compute-budget instructions + exactly one Safecrack `enter`
 *  where ops is the fee payer and the `payer` account, and appears nowhere else. */
function checkRelayTx(tx) {
  if (!tx.feePayer?.equals(ops.publicKey)) return "fee payer must be the relayer";
  const enters = [];
  for (const ix of tx.instructions) {
    if (ix.programId.equals(ComputeBudgetProgram.programId)) continue;
    if (!ix.programId.equals(PROGRAM_ID)) return "only Safecrack instructions are relayed";
    if (!Buffer.from(ix.data.subarray(0, 8)).equals(ENTER_DISC)) return "only tickets are relayed";
    enters.push(ix);
  }
  if (enters.length !== 1) return "exactly one ticket per transaction";
  const keys = enters[0].keys;
  if (!pools.has(keys[IDX.pool].pubkey.toBase58())) return "unknown pool";
  if (!keys[IDX.payer].pubkey.equals(ops.publicKey)) return "payer must be the relayer";
  if (keys.some((k, i) => i !== IDX.payer && k.pubkey.equals(ops.publicKey))) return "relayer used outside payer";
  if (keys[IDX.owner].pubkey.equals(ops.publicKey)) return "bad owner";
  return null;
}

async function relay(txBase64) {
  const tx = Transaction.from(Buffer.from(txBase64, "base64"));
  const problem = checkRelayTx(tx);
  if (problem) return { status: 400, body: { error: problem } };
  const owner = tx.instructions.find((ix) => ix.programId.equals(PROGRAM_ID)).keys[IDX.owner].pubkey.toBase58();
  if (rateLimited(relayHits, owner, RELAY_PER_MINUTE, 60_000)) return { status: 429, body: { error: "Slow down a little" } };
  tx.partialSign(ops);
  if (!tx.verifySignatures()) return { status: 400, body: { error: "missing ticket owner signature" } };
  const sig = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
  log("relayed ticket for", owner.slice(0, 6), sig.slice(0, 12));
  return { status: 200, body: { signature: sig } };
}

createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") return json(res, 204, {});
    if (req.method === "GET" && req.url === "/config")
      return json(res, 200, { ...d, relayer: ops.publicKey.toBase58() });
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && url.pathname === "/state") {
      const owner = url.searchParams.get("owner");
      return json(res, 200, await reads.state(owner && new PublicKey(owner).toBase58()));
    }
    if (req.method === "POST" && req.url === "/prepare") {
      const body = await readBody(req);
      return json(res, 200, { tx: await reads.prepare(body) });
    }
    if (req.method === "POST" && req.url === "/faucet") {
      const { owner } = await readBody(req);
      const r = await faucet(owner);
      return json(res, r.status, r.body);
    }
    if (req.method === "POST" && req.url === "/feedback") {
      const { owner, rounds, answer } = await readBody(req);
      const text = String(answer ?? "").trim().slice(0, 1000);
      if (!text) return json(res, 400, { error: "empty answer" });
      const line = { at: new Date().toISOString(), owner: new PublicKey(owner).toBase58(), rounds: Number(rounds) || 0, answer: text };
      appendFileSync(new URL("./logs/feedback.jsonl", import.meta.url), JSON.stringify(line) + "\n");
      log("feedback", JSON.stringify(line)); // hosted disks are wiped on redeploy, so keep a copy in the logs
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && req.url === "/relay") {
      const { tx } = await readBody(req);
      const r = await relay(tx);
      return json(res, r.status, r.body);
    }
    json(res, 404, { error: "not found" });
  } catch (e) {
    const msg = e?.logs?.find((l) => l.includes("Error Message"))?.split("Error Message: ")[1] ?? e?.message ?? "error";
    log("request failed:", msg);
    json(res, 400, { error: msg });
  }
}).listen(PORT, () => log(`faucet + relayer on :${PORT}, payer ${ops.publicKey.toBase58()}`));
