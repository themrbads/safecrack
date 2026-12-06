// Create the on-chain pool for a vault mode (roadmap 3.1, ADR 0012), record it in
// deployments/devnet.json as a draft, and optionally register it with the platform API.
// Needs the ops key (~/.config/solana/safecrack-ops.json) and ops/node_modules (cd ops && npm ci).
//
//   node scripts/create-mode-pool.mjs <mode> --config mode.json [--dry-run]
//        [--fund <play-USDC>]            seed the pot from the ops wallet with fund_pot (chain-v2 IDL)
//        [--register <https://host>]     sign in as the ops wallet and POST /api/v1/admin/modes
//
// mode.json holds the registry fields (packages/shared/src/modes.ts modeConfigSchema, without
// `mode`, `pool` and `status`) plus optional `pool` overrides: { roundSecs, stake, legs, feeds }.
// Example: { "title": "Starter vault", "theme": { "accent": "signal" } }
//
// The pool starts as a draft: the Railway crank leaves it alone, so scripts/mode-canary.mjs can
// run its four canary rounds. After the canary passes, set its status to "live" in
// deployments/devnet.json and flip the registry row (POST /api/v1/admin/modes/<pool>/status).
// Nothing is written unless the create transaction confirms; running it twice for the same
// pool id is refused (the program's `init` also refuses).

import { createPrivateKey, sign as edSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  BN, LEG, PYTH, USDC, connect, label, loadDeployment, log, opsKeypair, poolPda, saveDeployment,
  send, vaultPda,
} from "../ops/lib.mjs";

// The Solana packages live in ops/node_modules (the crank's own install).
const opsRequire = createRequire(new URL("../ops/package.json", import.meta.url));
const { Keypair, PublicKey } = opsRequire("@solana/web3.js");

const OFF = 4; // LEG_OFF (ADR 0004 A)
const MODES = [
  "sol_only", "btc_only", "multi_asset", "high_difficulty", "beginner", "weekend_mega", "event", "themed",
  "limited_time", "community", "sponsored", "tournament",
];

const leg = (kind, a, b, bps, text) => ({ kind, a, b, bps, label: label(text) });
const SOL_BTC = [PYTH.SOL, PYTH.BTC];
const CLASSIC = [
  leg(LEG.UP, 0, 0, 0, "SOL ends higher"),
  leg(LEG.UP, 1, 0, 0, "BTC ends higher"),
  leg(LEG.BEATS, 0, 1, 0, "SOL beats BTC"),
  leg(LEG.MOVES, 0, 0, 17, "SOL moves more than 0.17%"),
  leg(LEG.MOVES, 1, 0, 13, "BTC moves more than 0.13%"),
];
// One feed can only ask "up?" and "how far?", so the move calls nest: 10 possible results
// instead of 32. Thresholds are the 25/50/75/90th percentile of 24 settled 15-minute devnet
// rounds (docs/research/game-mode-design.md).
const single = (name, q) => [
  leg(LEG.UP, 0, 0, 0, `${name} ends higher`),
  ...q.map((bps) => leg(LEG.MOVES, 0, 0, bps, `${name} moves more than ${(bps / 100).toFixed(2)}%`)),
];

/**
 * What each mode is on chain (docs/research/game-mode-design.md has the reasoning; ADR 0012 the
 * table). Every value fits the deployed create_pool: 1-2 feeds, 5 legs, LEG_OFF, round_secs >= 60.
 */
export const PRESETS = {
  sol_only: { feeds: [PYTH.SOL], legs: single("SOL", [30, 50, 80, 100]) },
  btc_only: { feeds: [PYTH.BTC], legs: single("BTC", [25, 55, 80, 145]) },
  multi_asset: {
    feeds: SOL_BTC,
    legs: [
      leg(LEG.BEATS, 0, 1, 0, "SOL beats BTC"),
      leg(LEG.UP, 0, 0, 0, "SOL ends higher"),
      leg(LEG.UP, 1, 0, 0, "BTC ends higher"),
      leg(LEG.MOVES, 0, 0, 30, "SOL moves more than 0.30%"),
      leg(LEG.MOVES, 1, 0, 25, "BTC moves more than 0.25%"),
    ],
  },
  // Thresholds at the median 15-minute move, so every call is close to a coin flip (classic's
  // 0.17% / 0.13% calls came out "yes" 88% / 83% of the time).
  high_difficulty: {
    feeds: SOL_BTC,
    valveRounds: 12,
    legs: [
      leg(LEG.BEATS, 0, 1, 0, "SOL beats BTC"),
      leg(LEG.MOVES, 0, 0, 50, "SOL moves more than 0.50%"),
      leg(LEG.MOVES, 1, 0, 55, "BTC moves more than 0.55%"),
      leg(LEG.UP, 0, 0, 0, "SOL ends higher"),
      leg(LEG.UP, 1, 0, 0, "BTC ends higher"),
    ],
  },
  beginner: {
    feeds: SOL_BTC,
    stake: 1,
    legs: [
      leg(LEG.UP, 0, 0, 0, "SOL ends higher"),
      leg(LEG.UP, 1, 0, 0, "BTC ends higher"),
      leg(LEG.BEATS, 0, 1, 0, "SOL beats BTC"),
      leg(OFF, 0, 0, 0, "(off)"),
      leg(OFF, 0, 0, 0, "(off)"),
    ],
  },
  weekend_mega: { feeds: SOL_BTC, roundSecs: 3600, valveRounds: 0, legs: CLASSIC },
};
for (const m of MODES) PRESETS[m] ??= { feeds: SOL_BTC, legs: CLASSIC };

const PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const PLAIN = /^[^<>\u0000-\u001f\u007f]*$/;

/** Light checks here; the API validates the full schema again on --register. */
export function checkConfig(mode, c) {
  const errs = [];
  if (!MODES.includes(mode)) errs.push(`unknown mode ${mode} (one of ${MODES.join(", ")})`);
  if (typeof c.title !== "string" || !c.title.trim() || c.title.length > 40 || !PLAIN.test(c.title))
    errs.push("title: plain text, 1-40 characters");
  if (c.startsAt != null && c.endsAt != null && !(c.endsAt > c.startsAt)) errs.push("endsAt must be after startsAt");
  if (c.sponsor && (!PUBKEY.test(c.sponsor.wallet ?? "") || !c.sponsor.name)) errs.push("sponsor needs wallet and name");
  if (mode === "sponsored" && !c.sponsor) errs.push("a sponsored vault needs a sponsor");
  if ((mode === "community" || mode === "tournament") && !c.tag) errs.push(`a ${mode} vault needs a tag`);
  const p = c.pool ?? {};
  if (p.roundSecs != null && !(Number.isInteger(p.roundSecs) && p.roundSecs >= 60)) errs.push("pool.roundSecs >= 60");
  if (p.stake != null && !(p.stake > 0)) errs.push("pool.stake > 0");
  return errs;
}

function args(argv) {
  const out = { mode: argv[0], flags: {} };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const next = argv[i + 1];
    out.flags[a.slice(2)] = next && !next.startsWith("--") ? (i++, next) : true;
  }
  return out;
}

/** Next pool id after every pool this deployment knows about. */
function nextPoolId(d) {
  const ids = [
    d.cryptoPool, d.sportsPool, d.canaryPool, ...(d.retiredPools ?? []), ...(d.abandonedCanaryPools ?? []),
    ...(d.modePools ?? []),
  ].filter(Boolean).map((p) => p.poolId);
  return Math.max(4, ...ids) + 1;
}

/** Sign in with the ops key (SIWS); returns `post(path, json)` carrying the session cookie. */
export async function adminSession(base, kp) {
  const post = async (path, json, cookie) => {
    const r = await fetch(new URL(path, base), {
      method: "POST",
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(json),
    });
    const j = await r.json().catch(() => ({}));
    return { r, j };
  };
  const address = kp.publicKey.toBase58();
  const { j: start } = await post("/api/v1/auth/nonce", { address });
  // Ed25519 over the exact message, with node:crypto (no extra dependency).
  const seed = Buffer.from(kp.secretKey.slice(0, 32));
  const key = createPrivateKey({
    format: "jwk",
    key: { kty: "OKP", crv: "Ed25519", d: seed.toString("base64url"), x: Buffer.from(kp.publicKey.toBytes()).toString("base64url") },
  });
  const signature = edSign(null, Buffer.from(start.message, "utf8"), key).toString("base64");
  const { r: vr, j: vj } = await post("/api/v1/auth/verify", { address, message: start.message, signature });
  if (!vr.ok) throw new Error(`sign-in failed: ${JSON.stringify(vj)}`);
  const cookie = (vr.headers.get("set-cookie") ?? "").split(";")[0];
  return (path, json) => post(path, json, cookie);
}

/** Register the row as a draft. */
async function register(base, kp, body) {
  const post = await adminSession(base, kp);
  const { r, j } = await post("/api/v1/admin/modes", body);
  if (r.status === 409) log("registry already has this pool; left as it is");
  else if (!r.ok) throw new Error(`register failed (${r.status}): ${JSON.stringify(j)}`);
  else log("registered as draft:", j.pool);
}

async function main() {
  const { mode, flags } = args(process.argv.slice(2));
  if (!mode || !flags.config) {
    console.error("usage: node scripts/create-mode-pool.mjs <mode> --config file.json [--dry-run] [--fund N] [--register URL]");
    process.exit(2);
  }
  const config = JSON.parse(readFileSync(flags.config, "utf8"));
  const errs = checkConfig(mode, config);
  if (errs.length) {
    console.error(errs.join("\n"));
    process.exit(2);
  }
  const dry = Boolean(flags["dry-run"]);
  // A dry run never reads the ops key: it plans with a throwaway signer and sends nothing.
  const ops = dry ? Keypair.generate() : opsKeypair();
  const { program, provider } = connect(ops);
  const d = loadDeployment();
  const preset = PRESETS[mode];
  const o = config.pool ?? {};
  const roundSecs = o.roundSecs ?? preset.roundSecs ?? 900;
  const feeds = preset.feeds;
  const zero = new Array(32).fill(0);
  const poolId = o.poolId ?? nextPoolId(d);
  const pool = poolPda(dry ? new PublicKey(d.ops) : ops.publicKey, poolId);

  if ((d.modePools ?? []).some((p) => p.poolId === poolId || p.address === pool.toBase58())) {
    throw new Error(`pool ${poolId} is already in deployments/devnet.json`);
  }
  // First lock: a round boundary at least two rounds away, so the first round can open at once.
  const t = Math.floor(Date.now() / 1000) + 2 * roundSecs;
  const firstLock = Math.ceil(t / roundSecs) * roundSecs;
  const createArgs = {
    poolId,
    kind: 0,
    stake: new BN(Math.round((o.stake ?? preset.stake ?? 5) * USDC)),
    posterCutBps: 500,
    roundSecs,
    priceWindowSecs: 180,
    maxConfBps: 50,
    valveRounds: o.valveRounds ?? preset.valveRounds ?? 8,
    nFeeds: feeds.length,
    feedIds: [0, 1].map((i) => (feeds[i] ? Array.from(Buffer.from(feeds[i].feedId, "hex")) : zero)),
    feedAccounts: [0, 1].map((i) => feeds[i]?.account ?? PublicKey.default),
    legs: preset.legs,
    resolver: PublicKey.default,
    firstLockTs: new BN(firstLock),
  };
  const entry = {
    mode,
    address: pool.toBase58(),
    vault: vaultPda(pool).toBase58(),
    poolId,
    roundSecs,
    status: "draft",
    schedule: config.schedule ?? { type: "always" },
    startsAt: config.startsAt ?? null,
    endsAt: config.endsAt ?? null,
  };
  const { pool: _overrides, ...registry } = config;
  const body = { ...registry, mode, pool: entry.address };

  log(`${mode}: pool ${poolId} at ${entry.address}, ${roundSecs}s rounds, first lock ${new Date(firstLock * 1000).toISOString()}`);
  log("legs:", preset.legs.map((l) => Buffer.from(l.label).toString("utf8").replace(/\0+$/, "")).join(" | "));
  const ix = await program.methods
    .createPool(createArgs)
    .accountsPartial({ creator: ops.publicKey, pool, mint: new PublicKey(d.mint), vault: vaultPda(pool) })
    .instruction();
  if (dry) {
    log(`dry run: create_pool encodes to ${ix.data.length} bytes; registry body`, JSON.stringify(body));
    return;
  }
  if (await program.account.pool.fetchNullable(pool)) throw new Error(`pool ${poolId} already exists on chain`);
  const sig = await send(provider, [ix]);
  entry.createdSig = sig;
  d.modePools = [...(d.modePools ?? []), entry];
  saveDeployment(d);
  log("created", sig);

  if (flags.fund) {
    if (!program.methods.fundPot) throw new Error("fund_pot needs the chain-v2 IDL in idl/safecrack.json");
    const { fundPot } = await import("./mode-fund.mjs");
    entry.fundSig = await fundPot({ program, provider, ops, pool, mint: new PublicKey(d.mint), amount: Number(flags.fund) });
    saveDeployment(d);
  }
  if (flags.register) await register(flags.register, ops, body);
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
