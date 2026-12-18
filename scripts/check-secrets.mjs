#!/usr/bin/env node
// Compares the platform Worker's secret NAMES with the inventory in docs/security/secrets.md.
// It never reads or prints a secret value: `wrangler secret list` returns names only.
//
//   node scripts/check-secrets.mjs --offline          secrets.md against src/lib/env.ts (CI-safe)
//   node scripts/check-secrets.mjs --env staging      also runs `wrangler secret list --env staging`
//   node scripts/check-secrets.mjs                    same for production
//
// Exit 1: a secret exists but is not in the inventory, or a `required: yes` row is missing.
// The online mode needs the Safecrack Cloudflare login (see docs/security/secrets.md), so only
// the orchestrator runs it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = new URL("../", import.meta.url);
const INVENTORY = new URL("docs/security/secrets.md", ROOT);
const ENV_TS = new URL("workers/platform/src/lib/env.ts", ROOT);
const PLATFORM = fileURLToPath(new URL("workers/platform/", ROOT));

/**
 * Rows between <!-- secrets:start --> and <!-- secrets:end -->:
 * | `NAME` | holder | required (yes/no) | blast radius | rotation |
 * A name ending in `*` is a prefix (OTLP_*). Only rows whose holder starts with "platform"
 * describe secrets on the platform Worker.
 */
export function parseInventory(markdown) {
  const m = markdown.match(/<!-- secrets:start -->([\s\S]*?)<!-- secrets:end -->/);
  if (!m) throw new Error("secrets.md has no <!-- secrets:start --> ... <!-- secrets:end --> block");
  const rows = [];
  for (const line of m[1].split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    const name = cells[0]?.match(/^`([A-Z][A-Z0-9_]*\*?)`$/)?.[1];
    if (!name) continue;
    rows.push({ name, holder: cells[1] ?? "", required: (cells[2] ?? "").toLowerCase() === "yes" });
  }
  return rows;
}

const matches = (documented, name) =>
  documented.endsWith("*") ? name.startsWith(documented.slice(0, -1)) : documented === name;

/** Names the Env interface marks as secrets: a doc comment saying "Secret"/"Secrets", then fields. */
export function secretsInEnv(source) {
  const names = new Set();
  let armed = false;
  let plural = false;
  for (const line of source.split("\n")) {
    const t = line.trim();
    if (t.startsWith("/**") || t.startsWith("//") || t.startsWith("*")) {
      // A new comment starts a new decision; the continuation lines of a /** block only add to it.
      const continuation = t.startsWith("*") && !t.startsWith("*/");
      const secret = /\bSecrets?\b/.test(t);
      if (!continuation) {
        armed = secret;
        plural = /\bSecrets\b/.test(t);
      } else if (secret) {
        armed = true;
        plural = plural || /\bSecrets\b/.test(t);
      }
      continue;
    }
    const field = t.match(/^([A-Z][A-Z0-9_]*)\??:/);
    if (field && armed) {
      names.add(field[1]);
      if (!plural) armed = false;
    } else if (!field) {
      armed = false;
      plural = false;
    }
  }
  return names;
}

/** Problems between the platform rows of the inventory and a set of names. */
export function compare(rows, present, { checkRequired }) {
  const platform = rows.filter((r) => r.holder.toLowerCase().startsWith("platform"));
  const problems = [];
  for (const name of present) {
    if (!platform.some((r) => matches(r.name, name))) problems.push(`undocumented: ${name}`);
  }
  if (checkRequired) {
    for (const r of platform) {
      if (r.required && ![...present].some((n) => matches(r.name, n))) {
        problems.push(`missing (required): ${r.name}`);
      }
    }
  }
  return problems;
}

function wranglerNames(env) {
  const args = ["wrangler", "secret", "list", "--format", "json"];
  if (env !== "production") args.push("--env", env);
  const out = execFileSync("npx", args, { cwd: PLATFORM, encoding: "utf8" });
  return new Set(JSON.parse(out).map((s) => s.name));
}

function main() {
  const argv = process.argv.slice(2);
  const rows = parseInventory(readFileSync(INVENTORY, "utf8"));
  const offline = argv.includes("--offline");
  const e = argv.indexOf("--env");
  const env = e >= 0 ? argv[e + 1] : "production";
  const problems = offline
    ? compare(rows, secretsInEnv(readFileSync(ENV_TS, "utf8")), { checkRequired: false })
    : compare(rows, wranglerNames(env), { checkRequired: true });
  console.log(`${offline ? "offline" : env}: ${rows.length} documented rows`);
  if (!problems.length) return console.log("secrets match the inventory");
  for (const p of problems) console.error(p);
  process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
