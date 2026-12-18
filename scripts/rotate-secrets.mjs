#!/usr/bin/env node
// Prints the rotation steps for one secret. It does NOT touch Cloudflare, GitHub or any key:
// it only reads the instructions below, so it is safe to run anywhere.
//   node scripts/rotate-secrets.mjs NONCE_SECRET [staging|production]
// The full inventory (holder, blast radius) is docs/security/secrets.md.
const WINDOW_NOTE =
  "Keep the old value in *_PREVIOUS for 24 hours (longest a sign-in nonce or a webhook retry lives), then delete *_PREVIOUS.";

const generic = (name) => [
  `Generate a new random value on your machine (32 random bytes, base64). Do not paste it into chat, a file in the repo, or a PR.`,
  `Set it: cd workers/platform && npx wrangler secret put ${name} --env <env>   (use the Safecrack Cloudflare login, ~/.config/safecrack-cf)`,
  `Check the names: node scripts/check-secrets.mjs --env <env>`,
  `Run scripts/smoke.mjs against that environment.`,
];

const STEPS = {
  NONCE_SECRET: [
    "Copy the CURRENT value into NONCE_SECRET_PREVIOUS: npx wrangler secret put NONCE_SECRET_PREVIOUS --env <env> (paste from your password manager, not from a file in the repo).",
    ...generic("NONCE_SECRET").slice(0, 2),
    "Sign-in nonces issued before the change still verify through the previous value.",
    WINDOW_NOTE,
    "Then: npx wrangler secret delete NONCE_SECRET_PREVIOUS --env <env>",
  ],
  HELIUS_WEBHOOK_SECRET: [
    "Copy the CURRENT value into HELIUS_WEBHOOK_SECRET_PREVIOUS (wrangler secret put ... --env <env>).",
    "Generate a new value and set HELIUS_WEBHOOK_SECRET.",
    "In the Helius dashboard, edit the webhook and replace its auth header with the new value (docs/research/helius-webhooks.md).",
    "Deliveries that still carry the old header are accepted through the previous value.",
    WINDOW_NOTE,
    "Then: npx wrangler secret delete HELIUS_WEBHOOK_SECRET_PREVIOUS --env <env>",
  ],
  INDEXER_ADMIN_SECRET: [
    ...generic("INDEXER_ADMIN_SECRET"),
    "Update the copy that scripts/reindex.mjs reads (your local environment). Nothing else holds it.",
  ],
  TURNSTILE_SECRET: [
    "In the Cloudflare dashboard (Turnstile), rotate the widget secret key. Then set it: npx wrangler secret put TURNSTILE_SECRET --env <env>.",
    "The faucet refuses requests without it in production, so do both steps back to back.",
  ],
  HOT_KEY: [
    "The hot key pays fees and holds the faucet float. Rotating means a NEW wallet: run scripts/platform-hot-key.mjs, fund the new address (SOL and play-USDC), set HOT_KEY, then move what is left from the old wallet.",
    "Never print or paste the key array. Details: docs/security/secrets.md and docs/adr/0002-platform-core.md.",
  ],
  RPC_URL: [
    "Create a new Helius key in the Helius dashboard, set RPC_URL (staging first, then production), then delete the old key in Helius.",
  ],
  IP_HASH_SECRET: [
    "Set a new random IP_HASH_SECRET. Effect: daily IP hashes stop matching the ones stored before, so 'same network' memory resets. That is fine and expected.",
    ...generic("IP_HASH_SECRET").slice(1),
  ],
};

const name = process.argv[2];
if (!name || !STEPS[name]) {
  console.error(`usage: node scripts/rotate-secrets.mjs <${Object.keys(STEPS).join("|")}> [env]`);
  process.exit(1);
}
const env = process.argv[3] ?? "<env>";
console.log(`Rotate ${name} (${env}). This script only prints; run the commands yourself.\n`);
// Production is the top-level Worker: it has no --env flag.
const fill = (s) => (env === "production" ? s.replaceAll(" --env <env>", "") : s.replaceAll("<env>", env));
STEPS[name].forEach((s, i) => console.log(`${i + 1}. ${fill(s)}`));
