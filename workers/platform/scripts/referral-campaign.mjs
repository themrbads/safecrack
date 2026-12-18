#!/usr/bin/env node
// Referral campaigns are D1 rows (docs/adr/0007-sharing-and-referrals.md). This prints the SQL
// to create or end one, and runs it on the local dev database with --local. For staging or
// production, the orchestrator runs the printed `wrangler d1 execute ... --remote` command.
//
//   node scripts/referral-campaign.mjs create <id> "<name>" [--starts 2026-12-10] [--ends 2027-01-10]
//                                       [--daily-cap 5] [--total-cap 50] [--local]
//   node scripts/referral-campaign.mjs end <id> [--local]
//   node scripts/referral-campaign.mjs list [--local]
import { execFileSync } from "node:child_process";

const [cmd, ...rest] = process.argv.slice(2);
const flags = {};
const args = [];
for (let i = 0; i < rest.length; i++) {
  const a = rest[i];
  if (a === "--local") flags.local = true;
  else if (a.startsWith("--")) flags[a.slice(2)] = rest[++i];
  else args.push(a);
}

const die = (msg) => {
  console.error(msg);
  process.exit(1);
};
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const secs = (d) => {
  const t = Date.parse(d);
  if (Number.isNaN(t)) die(`bad date: ${d}`);
  return Math.floor(t / 1000);
};
const int = (v, name) => {
  if (v === undefined) return "NULL";
  if (!/^\d+$/.test(v)) die(`--${name} must be a whole number`);
  return v;
};

let sql;
if (cmd === "create") {
  const [id, name] = args;
  if (!id || !/^[a-z0-9-]{1,64}$/.test(id) || !name)
    die("usage: create <id: a-z 0-9 -> <name> [options]");
  const starts = flags.starts ? secs(flags.starts) : Math.floor(Date.now() / 1000);
  const ends = flags.ends ? secs(flags.ends) : "NULL";
  sql = `INSERT INTO referral_campaigns (id, name, starts_at, ends_at, daily_cap, total_cap, created_at)
VALUES (${q(id)}, ${q(name)}, ${starts}, ${ends}, ${int(flags["daily-cap"], "daily-cap")}, ${int(flags["total-cap"], "total-cap")}, ${Math.floor(Date.now() / 1000)});`;
} else if (cmd === "end") {
  const [id] = args;
  if (!id) die("usage: end <id>");
  sql = `UPDATE referral_campaigns SET ends_at = ${Math.floor(Date.now() / 1000)} WHERE id = ${q(id)};`;
} else if (cmd === "list") {
  sql =
    "SELECT id, name, starts_at, ends_at, daily_cap, total_cap FROM referral_campaigns ORDER BY starts_at DESC;";
} else {
  die("usage: referral-campaign.mjs create|end|list ... (see the top of this file)");
}

console.log(sql.replace(/\n/g, " "));
if (flags.local) {
  execFileSync(
    "npx",
    ["--no-install", "wrangler", "d1", "execute", "DB", "--local", "--command", sql],
    {
      stdio: "inherit",
    },
  );
} else {
  console.log(
    `\nTo run it on staging: npx wrangler d1 execute DB --env staging --remote --command "<the SQL above>"`,
  );
}
