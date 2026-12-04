#!/usr/bin/env node
// Empty the player-stats tables and rebuild them from the indexer's read model.
//
//   node scripts/rebuild-stats.mjs [--worker http://localhost:8787] [--steps 10] [--yes]
//
// Stats are a view of the chain-derived read model (tickets, rounds), so they can always be
// rebuilt. Steps:
//   1. POST /api/v1/internal/profiles/rebuild?steps=N   reset the stats tables, run N rollup steps
//   2. POST /api/v1/internal/profiles/step?steps=N      repeat until the Worker says `done`
// Each step reads a page of the indexer's change feed, so a call stays inside the Worker's CPU
// limit; the cron would finish the rest on its own, this just does it now. Rebuilding gives the
// same rows as running incrementally (a test checks it). Safe to run twice.
//
// Auth: INDEXER_ADMIN_SECRET from the environment, or workers/platform/.dev.vars for local dev.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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
const steps = Math.min(20, Math.max(1, Number(arg("steps", "10")) || 10));
const secret = process.env.INDEXER_ADMIN_SECRET ?? devVar("INDEXER_ADMIN_SECRET");
if (!secret) {
  console.error("Set INDEXER_ADMIN_SECRET (or put it in workers/platform/.dev.vars).");
  process.exit(2);
}
if (!/^http:\/\/(localhost|127\.0\.0\.1)/.test(worker) && !process.argv.includes("--yes")) {
  console.error(`${worker} is not local. This empties its stats tables first; add --yes to go on.`);
  process.exit(2);
}

async function post(path) {
  const res = await fetch(`${worker}/api/v1/internal/profiles${path}?steps=${steps}`, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}` },
  });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`);
  return res.json();
}

let r = await post("/rebuild");
let facts = r.facts;
let calls = 1;
console.log(`rebuild: ${r.steps} steps, ${r.facts} facts${r.done ? ", done" : ""}`);
while (!r.done) {
  r = await post("/step");
  facts += r.facts;
  calls++;
  console.log(`step ${calls}: ${r.steps} steps, ${r.facts} facts${r.done ? ", done" : ""}`);
}
console.log(`Stats rebuilt: ${facts} facts in ${calls} calls.`);
