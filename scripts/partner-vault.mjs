// Admin tooling for sponsored vaults (workstream: partners, ADR 0030). Runs with the ops key
// (~/.config/solana/safecrack-ops.json) outside agent sessions. Needs ops/node_modules (cd ops && npm ci).
//
// The money rule: the partner's own wallet adds to the pot with fund_pot on the vault this script
// helps make. Nothing here moves partner money, and the Worker never holds a partner key.
//
//   node scripts/partner-vault.mjs queue   --url <https://host>
//        list the campaign requests waiting for a vault
//   node scripts/partner-vault.mjs build   <campaignId> --url <https://host> --sponsor-wallet <address> [--dry-run]
//        make the draft pool for a request with scripts/create-mode-pool.mjs (a sponsored vault
//        starts as a draft, so the crank leaves it alone) and register it with vault-modes
//   (then run scripts/mode-canary.mjs on the new pool: canary first, as for every new vault)
//   node scripts/partner-vault.mjs activate <campaignId> <poolAddress> --url <https://host> [--note "..."]
//        tell the partner platform the vault exists, so the campaign goes live and funding is proved
//   node scripts/partner-vault.mjs reject  <campaignId> --url <https://host> [--note "..."]
//
// --url is required and is never guessed, so a command can't hit production by accident.

import { createPrivateKey, sign as edSign } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
// A partner picks one of these; they all exist in create-mode-pool's presets.
const THEMES = ["sponsored", "themed", "sol_only", "btc_only", "multi_asset", "beginner", "high_difficulty", "limited_time"];

export function parseArgs(argv) {
  const out = { cmd: argv[0], pos: [], flags: {} };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const next = argv[i + 1];
      out.flags[a.slice(2)] = next && !next.startsWith("--") ? (i++, next) : true;
    } else out.pos.push(a);
  }
  return out;
}

/** The registry config create-mode-pool.mjs takes, from a campaign request. Pure, so it is tested. */
export function configFor(campaign, sponsorWallet) {
  const errs = [];
  if (!THEMES.includes(campaign.theme)) errs.push(`theme ${campaign.theme} is not one a partner can pick`);
  if (!PUBKEY.test(sponsorWallet ?? "")) errs.push("--sponsor-wallet must be the partner's wallet address");
  if (!(campaign.ends_at > campaign.starts_at)) errs.push("the campaign ends before it starts");
  if (errs.length) return { errs };
  return {
    errs,
    mode: campaign.theme,
    config: {
      title: campaign.title.slice(0, 40),
      sponsor: { wallet: sponsorWallet, name: campaign.name.slice(0, 40) },
      startsAt: campaign.starts_at,
      endsAt: campaign.ends_at,
    },
  };
}

/** Sign in with the ops key (SIWS) and return { get, post } carrying the session cookie. */
async function session(base, kp) {
  const call = async (method, path, json, cookie) => {
    const r = await fetch(new URL(path, base), {
      method,
      headers: { ...(json ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
      body: json ? JSON.stringify(json) : undefined,
    });
    return { r, j: await r.json().catch(() => ({})) };
  };
  const address = kp.publicKey.toBase58();
  const { j: start } = await call("POST", "/api/v1/auth/nonce", { address });
  const seed = Buffer.from(kp.secretKey.slice(0, 32));
  const key = createPrivateKey({
    format: "jwk",
    key: { kty: "OKP", crv: "Ed25519", d: seed.toString("base64url"), x: Buffer.from(kp.publicKey.toBytes()).toString("base64url") },
  });
  const signature = edSign(null, Buffer.from(start.message, "utf8"), key).toString("base64");
  const { r, j } = await call("POST", "/api/v1/auth/verify", { address, message: start.message, signature });
  if (!r.ok) throw new Error(`sign-in failed: ${JSON.stringify(j)}`);
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  return { get: (p) => call("GET", p, undefined, cookie), post: (p, body) => call("POST", p, body, cookie) };
}

async function ops() {
  const { opsKeypair } = await import("../ops/lib.mjs");
  return opsKeypair();
}

const need = (flags, name) => {
  if (!flags[name] || flags[name] === true) throw new Error(`--${name} is required`);
  return String(flags[name]);
};

async function main() {
  const { cmd, pos, flags } = parseArgs(process.argv.slice(2));
  if (!["queue", "build", "activate", "reject"].includes(cmd)) {
    console.error("usage: node scripts/partner-vault.mjs queue|build|activate|reject … --url <https://host>  (see the top of this file)");
    process.exit(2);
  }
  const base = need(flags, "url");
  if (!/^https?:\/\//.test(base)) throw new Error("--url must start with https:// (or http://localhost for dev)");
  const api = await session(base, await ops());
  const queue = async () => {
    const { r, j } = await api.get("/api/v1/admin/partners/campaigns?status=requested");
    if (!r.ok) throw new Error(`queue failed (${r.status}): ${JSON.stringify(j)}`);
    return j.campaigns;
  };

  if (cmd === "queue") {
    for (const c of await queue()) {
      console.log(`${c.id}  ${c.name}  "${c.title}"  ${c.theme}  ${new Date(c.starts_at * 1000).toISOString().slice(0, 10)} to ${new Date(c.ends_at * 1000).toISOString().slice(0, 10)}`);
    }
    return;
  }
  const [id, pool] = pos;
  if (!id) throw new Error("a campaign id is required");

  if (cmd === "build") {
    const c = (await queue()).find((x) => x.id === id);
    if (!c) throw new Error(`campaign ${id} is not waiting for a vault`);
    const built = configFor(c, flags["sponsor-wallet"]);
    if (built.errs.length) throw new Error(built.errs.join("\n"));
    const dir = mkdtempSync(join(tmpdir(), "partner-vault-"));
    const file = join(dir, "mode.json");
    writeFileSync(file, JSON.stringify(built.config));
    const script = fileURLToPath(new URL("./create-mode-pool.mjs", import.meta.url));
    const run = spawnSync(
      process.execPath,
      [script, built.mode, "--config", file, ...(flags["dry-run"] ? ["--dry-run"] : ["--register", base])],
      { stdio: "inherit" },
    );
    if (run.status !== 0) throw new Error("create-mode-pool.mjs failed; nothing was activated");
    console.log("\nNext: run scripts/mode-canary.mjs on the new pool, then:");
    console.log(`  node scripts/partner-vault.mjs activate ${id} <poolAddress> --url ${base}`);
    return;
  }
  if (cmd === "activate") {
    if (!PUBKEY.test(pool ?? "")) throw new Error("a pool address is required after the campaign id");
    const { r, j } = await api.post(`/api/v1/admin/partners/campaigns/${id}/decision`, { decision: "activate", pool, note: String(flags.note ?? "") });
    if (!r.ok) throw new Error(`activate failed (${r.status}): ${JSON.stringify(j)}`);
    console.log("campaign is live:", JSON.stringify(j.campaign));
    return;
  }
  const { r, j } = await api.post(`/api/v1/admin/partners/campaigns/${id}/decision`, { decision: "reject", note: String(flags.note ?? "") });
  if (!r.ok) throw new Error(`reject failed (${r.status}): ${JSON.stringify(j)}`);
  console.log("campaign rejected");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    () => process.exit(0),
    (e) => {
      console.error(e?.message ?? e);
      process.exit(1);
    },
  );
}
