#!/usr/bin/env node
// Load tests with nothing but Node (global fetch and WebSocket): no package to download.
//
//   node scripts/load-run.mjs all                              prints the plan and its cost, sends nothing
//   node scripts/load-run.mjs all --run                        sends it (default target http://localhost:8787)
//   LOAD_TARGET=https://safecrack-staging.<acct>.workers.dev \
//     node scripts/load-run.mjs sockets --target $LOAD_TARGET --run --used-requests 1200
//
// Scenarios: sockets (N sockets on a VaultRoom), relay (bursts of malformed ticket buys: the
// validation and rate-limit path, no chain traffic), reads (state, config, leaderboard reads),
// cron (local only: fires scheduled ticks through wrangler dev and times them).
// Production is never a valid target (tests/load/lib.mjs). A staging run is capped at 5% of each
// daily free quota; pass what the dashboard already shows for today with --used-requests etc.
import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { checkCap, checkTarget, estimate, planTable, summarize } from "../tests/load/lib.mjs";
import { parseArgs } from "./lib/ops.mjs";

const args = parseArgs(process.argv.slice(2), ["run"]);
const first = process.argv[2];
const want = !first || first.startsWith("--") ? "all" : first;
const target = String(args.target ?? "http://localhost:8787").replace(/\/$/, "");
const check = checkTarget(target, process.env);
if (!check.ok) {
  console.error(`Refusing ${target}: ${check.reason}.`);
  process.exit(2);
}
const local = check.local;
const n = {
  sockets: Number(args.sockets ?? 200),
  relay: Number(args.relay ?? 300),
  reads: Number(args.reads ?? 600),
  cron: Number(args.cron ?? 10),
};
const pick = (name) => want === "all" || want === name;
const units = Object.fromEntries(Object.entries(n).filter(([k]) => pick(k) && !(k === "cron" && !local)));
if (!Object.keys(units).length) {
  console.error("Nothing to run. Scenarios: sockets, relay, reads, cron (cron is local only), all.");
  process.exit(2);
}

const plan = estimate(units);
const usedToday = {
  requests: Number(args["used-requests"] ?? 0),
  d1Reads: Number(args["used-d1-reads"] ?? 0),
  d1Writes: Number(args["used-d1-writes"] ?? 0),
  doRequests: Number(args["used-do-requests"] ?? 0),
};
const cap = checkCap(plan, { local, usedToday });
console.log(`Target ${target} (${local ? "local: no quota used" : "staging: counts against the free daily quotas"})`);
console.log(`Plan: ${Object.entries(units).map(([k, v]) => `${k} x${v}`).join(", ")}`);
console.log(`About ${plan.requests} requests, ${plan.doRequests} live-room requests, ${plan.d1Reads} D1 reads, ${plan.d1Writes} D1 writes (estimates).`);
console.log(planTable(cap.rows));
if (!cap.ok) {
  console.error(`Over the ${local ? "" : "5% "}cap. Lower the counts or wait for tomorrow's quota.`);
  process.exit(2);
}
if (!args.run) {
  console.log("Dry run. Add --run to send it.");
  process.exit(0);
}

const results = {};
const api = `${target}/api/v1`;

/** Run `total` calls, `concurrency` at a time. */
async function pool(total, concurrency, make) {
  const ms = [];
  const statuses = {};
  let next = 0;
  const worker = async () => {
    while (next < total) {
      const i = next++;
      const t = performance.now();
      let status;
      try {
        status = await make(i);
      } catch {
        status = "error";
      }
      ms.push(performance.now() - t);
      statuses[status] = (statuses[status] ?? 0) + 1;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return summarize(ms, statuses);
}

const concurrency = Number(args.concurrency ?? 20);
const get = (path) => async () => (await fetch(`${api}${path}`)).status;

if (units.reads) {
  const paths = ["/health", "/game/config", "/game/state", "/leaderboards/overall/weekly"];
  results.reads = await pool(units.reads, concurrency, (i) => get(paths[i % paths.length])());
}

if (units.relay) {
  // Not base64 of a transaction: the Worker must say 400 (or 429) without touching D1 or RPC.
  results.relay = await pool(units.relay, concurrency, async () => {
    const r = await fetch(`${api}/game/relay`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tx: "bm90IGEgdHJhbnNhY3Rpb24=" }) });
    await r.arrayBuffer();
    return r.status;
  });
}

if (units.sockets) {
  const config = await (await fetch(`${api}/game/config`)).json().catch(() => ({}));
  const pool0 = args.pool ?? config.cryptoPool?.address;
  if (!pool0) {
    console.error("Could not find a pool address from /game/config; pass --pool <address>.");
    process.exit(1);
  }
  const url = `${target.replace(/^http/, "ws")}/api/v1/vaults/${pool0}/live`;
  const hold = Number(args.hold ?? 15) * 1000;
  // The Worker allows 30 connects a minute per IP. Locally each group of 25 sockets presents
  // its own cf-connecting-ip; on staging that header is overwritten, so go at 25 a minute.
  const perMinute = local ? Infinity : 25;
  const opened = [];
  const connectMs = [];
  const statuses = { open: 0, refused: 0 };
  let messages = 0;
  const started = performance.now();
  for (let i = 0; i < units.sockets; i++) {
    if (i && i % perMinute === 0) await new Promise((r) => setTimeout(r, 61_000));
    const t = performance.now();
    const ws = new WebSocket(url, { headers: local ? { "cf-connecting-ip": `10.9.${Math.floor(i / 25)}.1` } : {} });
    ws.addEventListener("message", () => messages++);
    opened.push(
      new Promise((resolve) => {
        ws.addEventListener("open", () => {
          statuses.open++;
          connectMs.push(performance.now() - t);
          resolve(ws);
        });
        ws.addEventListener("error", () => {
          statuses.refused++;
          resolve(null);
        });
        setTimeout(() => resolve(null), 10_000);
      }),
    );
    if (local && i % 50 === 49) await new Promise((r) => setTimeout(r, 50));
  }
  const sockets = (await Promise.all(opened)).filter(Boolean);
  await new Promise((r) => setTimeout(r, hold));
  for (const ws of sockets) ws.close();
  results.sockets = { ...summarize(connectMs, statuses), held: sockets.length, messagesReceived: messages, seconds: Math.round((performance.now() - started) / 1000) };
}

if (units.cron) {
  // wrangler dev --test-scheduled exposes the cron handler here. Wall time only: CPU time is not
  // visible from outside (read it in the Workers dashboard, or `wrangler tail`).
  const ms = [];
  const statuses = {};
  for (let i = 0; i < units.cron; i++) {
    const t = performance.now();
    const r = await fetch(`${target}/cdn-cgi/handler/scheduled?cron=*+*+*+*+*&time=${Date.now() + i * 60_000}`).catch(() => null);
    ms.push(performance.now() - t);
    const s = r ? r.status : "error";
    statuses[s] = (statuses[s] ?? 0) + 1;
  }
  results.cron = summarize(ms, statuses);
}

console.log(JSON.stringify(results, null, 2));
if (args.json) writeFileSync(String(args.json), `${JSON.stringify({ target, local, units, plan, results }, null, 2)}\n`);
