// Parity check for the Cloudflare crank (ADR 0022): did the Worker's shadow plan want the same
// transactions the Railway crank really sent? Read-only: it reads the Worker's /shadow list and the
// ops wallet's transactions from an RPC, and prints a report. It never sends and needs no key.
//
//   node scripts/crank-parity.mjs <hours> --url https://safecrack-crank-staging.<sub>.workers.dev
//        [--rpc https://api.devnet.solana.com]   (default: RPC_URL env, then public devnet)
//        [--grace 180]                           seconds the old crank gets before a plan counts as missed
//        [--slack 900]                           seconds the first plan may be later than the window start
//        [--json]
//
// Exit code 0 when misses plus extras are at most 1% of the plan, no price recording was missed, the
// shadow log covers the whole window (first plan within --slack of the start) and the /shadow list was
// read to the end, 1 otherwise (the cutover gate in docs/ops/crank-runbook.md). 2 on bad input or a failed read.
//
// Matching: open_round by pool and round id, record_price by round and phase, settle and void_round
// by round. Claims differ on purpose (Railway pays one ticket per transaction, the Worker three), so
// they are compared per round: a round with planned claims should have real claims, and the reverse.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58decode(s) {
  const bytes = [];
  for (const ch of s) {
    let carry = ALPHABET.indexOf(ch);
    if (carry < 0) throw new Error("bad base58");
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (const ch of s) {
    if (ch !== "1") break;
    bytes.push(0);
  }
  return Uint8Array.from(bytes.reverse());
}

const here = dirname(fileURLToPath(import.meta.url));
const idl = JSON.parse(readFileSync(join(here, "../idl/safecrack.json"), "utf8"));
const DISC = new Map(
  idl.instructions
    .filter((i) => ["open_round", "record_price", "settle", "void_round", "claim"].includes(i.name))
    .map((i) => [Buffer.from(i.discriminator).toString("hex"), i.name]),
);

/** The crank actions inside one transaction as returned by getTransaction (encoding "json"). Failed transactions give none. */
export function actionsOf(tx, programId) {
  if (!tx || tx.meta?.err) return [];
  const keys = [...tx.transaction.message.accountKeys, ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  const out = [];
  for (const ix of tx.transaction.message.instructions) {
    if (keys[ix.programIdIndex] !== programId) continue;
    const data = base58decode(ix.data);
    const name = DISC.get(Buffer.from(data.subarray(0, 8)).toString("hex"));
    if (!name) continue;
    const acc = ix.accounts.map((i) => keys[i]);
    const at = tx.blockTime ?? null;
    if (name === "open_round") {
      const id = Number(new DataView(data.buffer, data.byteOffset + 8, 8).getBigUint64(0, true));
      out.push({ type: name, key: `open_round:${acc[0]}:${id}`, round: acc[1], at });
    } else if (name === "record_price") {
      out.push({ type: name, key: `record_price:${acc[1]}:${data[8]}`, round: acc[1], at });
    } else if (name === "settle" || name === "void_round") {
      out.push({ type: name, key: `${name}:${acc[1]}`, round: acc[1], at });
    } else {
      out.push({ type: "claim", key: `claim:${acc[1]}`, round: acc[1], at });
    }
  }
  return out;
}

const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null);
const p95 = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * 0.95))] : null);

/**
 * planned: rows of /shadow ({ key, action, pool, round, roundId, plannedAt }).
 * real:    actions from actionsOf(), with `at` (block time).
 * Plans younger than `grace` seconds are not judged yet; real actions before the first plan are not extras.
 */
export function compare(planned, real, { now, grace = 180, hours, slack = 900, truncated = false } = {}) {
  const start = planned.length ? Math.min(...planned.map((p) => p.plannedAt)) : now;
  const isClaim = (x) => (x.action ?? x.type) === "claim";
  const roundOfPlan = (p) => p.round;
  const types = ["open_round", "record_price", "settle", "void_round", "claim"];
  const rows = {};
  const report = { start, end: now - grace, types: rows, missed: [], extras: [], matched: 0, planned: 0 };
  // The window the caller asked for began at now - hours*3600. A Worker that was dead for the first part
  // of it has a first plan later than that: the gate must not pass on the part that was covered.
  report.windowStart = hours ? now - hours * 3600 : null;
  report.lateStart = hours ? planned.length > 0 && start > report.windowStart + Math.max(slack, grace) : false;
  report.truncated = Boolean(truncated);
  const realByKey = new Map();
  const realClaimRounds = new Set();
  for (const r of real) {
    if (r.type === "claim") realClaimRounds.add(r.round);
    else if (!realByKey.has(r.key)) realByKey.set(r.key, r);
  }
  const planKeys = new Set();
  const planClaimRounds = new Set();
  for (const t of types) rows[t] = { planned: 0, matched: 0, missed: 0, extras: 0, delays: [] };
  for (const p of planned) {
    if (p.plannedAt > now - grace) continue; // too young to judge
    const t = p.action;
    rows[t].planned++;
    report.planned++;
    if (isClaim(p)) {
      planClaimRounds.add(roundOfPlan(p));
      continue;
    }
    planKeys.add(p.key);
    const hit = realByKey.get(p.key);
    if (hit) {
      rows[t].matched++;
      report.matched++;
      if (hit.at != null) rows[t].delays.push(hit.at - p.plannedAt);
    } else {
      rows[t].missed++;
      report.missed.push(p.key);
    }
  }
  // Claim plans are one row per batch: judge by round.
  for (const r of planClaimRounds) {
    const n = planned.filter((p) => isClaim(p) && roundOfPlan(p) === r && p.plannedAt <= now - grace).length;
    if (realClaimRounds.has(r)) {
      rows.claim.matched += n;
      report.matched += n;
    } else {
      rows.claim.missed += n;
      report.missed.push(`claim:${r}`);
    }
  }
  for (const [key, r] of realByKey) {
    if (planKeys.has(key) || r.at == null || r.at < start || r.at > now - grace) continue;
    rows[r.type].extras++;
    report.extras.push(key);
  }
  for (const r of realClaimRounds) {
    if (!planClaimRounds.has(r)) {
      const at = real.find((x) => x.type === "claim" && x.round === r)?.at;
      if (at != null && at >= start && at <= now - grace) {
        rows.claim.extras++;
        report.extras.push(`claim:${r}`);
      }
    }
  }
  for (const t of types) {
    rows[t].medianDelay = median(rows[t].delays);
    rows[t].p95Delay = p95(rows[t].delays);
    delete rows[t].delays;
  }
  const bad = report.missed.length + report.extras.length;
  report.mismatchPct = report.planned ? (100 * bad) / report.planned : 0;
  report.missedPrice = report.missed.some((k) => k.startsWith("record_price:"));
  report.pass = report.planned > 0 && report.mismatchPct <= 1 && !report.missedPrice && !report.lateStart && !report.truncated;
  return report;
}

export function format(report) {
  const f = (n) => (n == null ? "-" : `${n}s`);
  const lines = ["type          planned matched missed extras  median  p95"];
  for (const [t, r] of Object.entries(report.types))
    lines.push(`${t.padEnd(13)} ${String(r.planned).padStart(7)} ${String(r.matched).padStart(7)} ${String(r.missed).padStart(6)} ${String(r.extras).padStart(6)} ${f(r.medianDelay).padStart(7)} ${f(r.p95Delay).padStart(5)}`);
  lines.push(
    `window ${new Date(report.start * 1000).toISOString()} .. ${new Date(report.end * 1000).toISOString()}`,
    `planned ${report.planned}, matched ${report.matched}, missed ${report.missed.length}, extras ${report.extras.length}, mismatch ${report.mismatchPct.toFixed(2)}%`,
    report.planned === 0 ? "NO DATA: nothing was planned in this window" : report.pass ? "PASS" : "FAIL",
  );
  if (report.missedPrice) lines.push("  FAIL reason: a price recording was missed");
  if (report.lateStart)
    lines.push(`  FAIL reason: the shadow log starts ${new Date(report.start * 1000).toISOString()}, after the window start ${new Date(report.windowStart * 1000).toISOString()}: the Worker did not cover the whole window`);
  if (report.truncated) lines.push("  FAIL reason: the /shadow list was cut short, the newest plans are missing");
  for (const k of report.missed.slice(0, 15)) lines.push(`  missed ${k}`);
  for (const k of report.extras.slice(0, 15)) lines.push(`  extra  ${k}`);
  return lines.join("\n");
}

async function rpc(url, method, params) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      continue;
    }
    const body = await res.json();
    if (body.error) throw new Error(`${method}: ${body.error.message}`);
    return body.result;
  }
  throw new Error(`${method}: rate limited`);
}

const MAX_SHADOW_PAGES = 50;

/** Reads every page of /shadow. `truncated` stays true only when the pages ran out before the list did. */
export async function readShadow(url, hours, fetchFn = fetch) {
  const base = `${url.replace(/\/$/, "")}/shadow?hours=${hours}&limit=2000`;
  const rows = [];
  let after = 0;
  for (let page = 0; page < MAX_SHADOW_PAGES; page++) {
    const body = await (await fetchFn(`${base}&after=${after}`)).json();
    if (!Array.isArray(body.rows)) throw new Error("the Worker's /shadow answer has no rows");
    if (typeof body.truncated !== "boolean") throw new Error("the Worker's /shadow answer has no truncated flag");
    rows.push(...body.rows);
    if (!body.truncated) return { rows, truncated: false };
    if (!body.nextAfter || body.nextAfter <= after) return { rows, truncated: true };
    after = body.nextAfter;
  }
  return { rows, truncated: true };
}

async function realActions(rpcUrl, ops, programId, since) {
  const out = [];
  let before;
  for (;;) {
    const sigs = await rpc(rpcUrl, "getSignaturesForAddress", [ops, { limit: 1000, ...(before ? { before } : {}) }]);
    if (sigs.length === 0) break;
    const inWindow = sigs.filter((s) => s.blockTime == null || s.blockTime >= since - 600);
    const okSigs = inWindow.filter((s) => !s.err);
    for (let i = 0; i < okSigs.length; i += 4) {
      const batch = okSigs.slice(i, i + 4);
      const txs = await Promise.all(batch.map((s) => rpc(rpcUrl, "getTransaction", [s.signature, { encoding: "json", maxSupportedTransactionVersion: 0 }])));
      for (const tx of txs) out.push(...actionsOf(tx, programId));
    }
    if (inWindow.length < sigs.length) break;
    before = sigs[sigs.length - 1].signature;
  }
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const hours = Number(args.find((a) => /^[0-9.]+$/.test(a)));
  const url = opt("--url");
  if (!hours || !url) {
    console.error("usage: node scripts/crank-parity.mjs <hours> --url https://<crank worker> [--rpc URL] [--grace 180] [--slack 900] [--json]");
    process.exit(2);
  }
  const rpcUrl = opt("--rpc") ?? process.env.RPC_URL ?? "https://api.devnet.solana.com";
  const grace = Number(opt("--grace") ?? 180);
  const slack = Number(opt("--slack") ?? 900);
  const d = JSON.parse(readFileSync(join(here, "../deployments/devnet.json"), "utf8"));
  const now = Math.floor(Date.now() / 1000);
  try {
    const { rows, truncated } = await readShadow(url, hours);
    const planned = rows.map((r) => ({ key: r.key, action: r.action, pool: r.pool, round: r.round, roundId: r.roundId, plannedAt: r.plannedAt }));
    const real = await realActions(rpcUrl, d.ops, d.programId, now - hours * 3600);
    const report = compare(planned, real, { now, grace, hours, slack, truncated });
    console.log(args.includes("--json") ? JSON.stringify(report, null, 2) : format(report));
    process.exit(report.pass ? 0 : 1);
  } catch (e) {
    console.error(`parity check failed: ${e.message}`);
    process.exit(2);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
