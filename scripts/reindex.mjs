#!/usr/bin/env node
// Drop and rebuild the indexer's D1 read model from the chain, then prove it matches.
//
//   node scripts/reindex.mjs [--worker http://localhost:8787] [--rpc <devnet RPC URL>] [--yes]
//
// Runs in Node, not in the Worker: public devnet answers 403 to requests from Workers, and a
// rebuild needs more requests than one Worker invocation may make. Steps:
//   1. POST /api/v1/internal/indexer/reset            empty the read model
//   2. getSignaturesForAddress(program) back to the deploy, getTransaction for each one
//   3. POST /api/v1/internal/indexer/ingest           25 transactions at a time, oldest first;
//      failed transactions go in `failed` (recorded with ok = 0, never fetched)
//   4. catch up with transactions that landed meanwhile, then
//      POST /api/v1/internal/indexer/cursor           the cron's forward poll resumes from here
//   5. getMultipleAccounts(all pools and rounds) → POST /api/v1/internal/indexer/verify,
//      300 accounts a call, with the slot the accounts were read at
// Exit code 1 if any round differs from its account. Every read is `finalized`, so nothing
// rebuilt here can be rolled back (the live cron and webhook use `confirmed`).
//
// Auth: INDEXER_ADMIN_SECRET from the environment, or workers/platform/.dev.vars for local dev.
// RPC: --rpc, else $RPC_URL, else public devnet (fine from Node, about 9 requests a second).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PROGRAM_ID = "67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

function devVar(name) {
  const file = join(root, "workers/platform/.dev.vars");
  if (!existsSync(file)) return undefined;
  const line = readFileSync(file, "utf8")
    .split("\n")
    .find((l) => l.startsWith(`${name}=`));
  return line?.slice(name.length + 1).trim().replace(/^"|"$/g, "");
}

const worker = arg("worker", process.env.WORKER_URL ?? "http://localhost:8787").replace(/\/$/, "");
const rpcUrl = arg("rpc", process.env.RPC_URL ?? "https://api.devnet.solana.com");
const program = arg("program", PROGRAM_ID);
const secret = process.env.INDEXER_ADMIN_SECRET ?? devVar("INDEXER_ADMIN_SECRET");
if (!secret) {
  console.error("Set INDEXER_ADMIN_SECRET (or put it in workers/platform/.dev.vars).");
  process.exit(2);
}
if (!/^http:\/\/(localhost|127\.0\.0\.1)/.test(worker) && !process.argv.includes("--yes")) {
  console.error(`${worker} is not local. This empties its read model first; add --yes to go on.`);
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastRpc = 0;
async function rpc(method, params) {
  for (let attempt = 0; ; attempt++) {
    const wait = lastRpc + 120 - Date.now();
    if (wait > 0) await sleep(wait);
    lastRpc = Date.now();
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    if (res.status === 429 && attempt < 5) {
      await sleep(2000 * (attempt + 1));
      continue;
    }
    if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
    const body = await res.json();
    if (body.error) throw new Error(`${method}: ${body.error.message}`);
    return body.result;
  }
}

async function api(path, body) {
  const res = await fetch(`${worker}/api/v1/internal/indexer${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${JSON.stringify(json)}`);
  return json;
}

const t0 = Date.now();
await api("/reset", {});
console.log(`reset ${worker}`);

const sigs = [];
let before;
for (;;) {
  const page = await rpc("getSignaturesForAddress", [program, { before, limit: 1000, commitment: "finalized" }]);
  sigs.push(...page);
  if (page.length < 1000) break;
  before = page[page.length - 1].signature;
}
const head = sigs[0]?.signature;
console.log(`${sigs.length} signatures (${sigs.filter((s) => s.err !== null).length} failed)`);

let applied = 0;
async function ingest(newestFirst) {
  const list = [...newestFirst].reverse(); // oldest first
  const failed = list
    .filter((s) => s.err !== null)
    .map((s) => ({ signature: s.signature, slot: s.slot, blockTime: s.blockTime ?? null }));
  for (let i = 0; i < failed.length; i += 1000) await api("/ingest", { txs: [], failed: failed.slice(i, i + 1000) });
  const ok = list.filter((s) => s.err === null);
  for (let i = 0; i < ok.length; i += 25) {
    const txs = [];
    for (const s of ok.slice(i, i + 25)) {
      const tx = await rpc("getTransaction", [
        s.signature,
        { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "finalized" },
      ]);
      if (!tx) throw new Error(`transaction ${s.signature} not found`);
      txs.push(tx);
    }
    applied += (await api("/ingest", { txs })).applied;
    process.stdout.write(`\ringested ${applied}`);
  }
}
await ingest(sigs);
// The game keeps running during the rebuild: catch up with what landed meanwhile, so the
// check below compares like with like. (The cron's forward poll would do this too.)
let newest = head;
for (let pass = 0; newest && pass < 5; pass++) {
  const newer = await rpc("getSignaturesForAddress", [program, { until: newest, limit: 1000, commitment: "finalized" }]);
  if (!newer.length) break;
  await ingest(newer);
  newest = newer[0].signature;
}
console.log();
if (newest) await api("/cursor", { head: newest, backfillDone: true });

const { pools, rounds } = await api("/addresses");
const addresses = [...pools, ...rounds];
// /verify takes at most 2 MB, so 300 accounts (a Round account is ~400 bytes as base64) a call.
const report = { checkedRounds: 0, chain: { tickets: 0, settled: 0, void: 0 }, drift: [] };
for (let i = 0; i < addresses.length; i += 300) {
  const accounts = {};
  let slot = Number.MAX_SAFE_INTEGER;
  for (let j = i; j < Math.min(i + 300, addresses.length); j += 100) {
    const part = addresses.slice(j, Math.min(j + 100, i + 300));
    const res = await rpc("getMultipleAccounts", [part, { encoding: "base64", commitment: "finalized" }]);
    slot = Math.min(slot, res.context.slot);
    part.forEach((a, k) => {
      accounts[a] = res.value[k]?.data?.[0] ?? null;
    });
  }
  const part = await api("/verify", { accounts, slot });
  report.checkedRounds += part.checkedRounds;
  for (const k of Object.keys(report.chain)) report.chain[k] += part.chain[k];
  report.drift.push(...part.drift);
}
const status = await (await fetch(`${worker}/api/v1/indexer/status`)).json();

console.log("read model:", JSON.stringify(status.counts));
console.log("chain (round accounts):", JSON.stringify(report.chain));
// stale_account: the account read was older than a settle D1 already has (no write, not a
// failure). Anything else starting with round_ means the rebuild got a round wrong.
const roundDrift = report.drift.filter((d) => d.kind.startsWith("round_"));
for (const d of report.drift) console.log("drift:", JSON.stringify(d));
console.log(
  roundDrift.length
    ? `FAIL: ${roundDrift.length} rounds differ from chain`
    : `OK: ${report.checkedRounds} rounds match chain (${Math.round((Date.now() - t0) / 1000)} s)`,
);
process.exit(roundDrift.length ? 1 : 0);
