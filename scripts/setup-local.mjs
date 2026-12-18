// Makes the git-ignored local config a new teammate needs. Run once from the repo root:
//   node scripts/setup-local.mjs
// Every value is a fresh throwaway made here (nothing secret is read or sent anywhere).
import { existsSync, writeFileSync } from "node:fs";
import { generateKeyPairSync, randomBytes } from "node:crypto";

const hex = (n = 32) => randomBytes(n).toString("hex");
const b64u = (b) => Buffer.from(b).toString("base64url");

// A throwaway devnet "hot key" as a JSON array of 64 bytes (private d + public x), like the Worker expects.
const ed = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
const hotKey = JSON.stringify([...Buffer.from(ed.d, "base64url"), ...Buffer.from(ed.x, "base64url")]);

// A throwaway VAPID pair for web push (P-256: public point and private d, base64url).
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
const vapidPublic = b64u(Buffer.concat([Buffer.from([4]), Buffer.from(ec.x, "base64url"), Buffer.from(ec.y, "base64url")]));

const devVars = `# Local Worker secrets. Throwaway values from scripts/setup-local.mjs. Never commit.
ENVIRONMENT=development
# Needs a devnet RPC that allows getProgramAccounts; free key at https://dashboard.helius.dev
RPC_URL=https://api.devnet.solana.com
HOT_KEY=${hotKey}
NONCE_SECRET=${hex()}
HELIUS_WEBHOOK_SECRET=${hex()}
INDEXER_ADMIN_SECRET=${hex()}
IP_HASH_SECRET=${hex()}
WEBHOOK_MASTER_SECRET=${hex()}
VAPID_PUBLIC_KEY=${vapidPublic}
VAPID_PRIVATE_KEY=${b64u(Buffer.from(ec.d, "base64url"))}
VAPID_SUBJECT=mailto:dev@localhost.test
# Wallet(s) allowed into /admin screens, comma separated. Put your own devnet wallet here.
ADMIN_WALLETS=
# Leave empty: the human check is skipped when there is no key.
TURNSTILE_SECRET=
`;
const appEnv = `# Local app build settings. Never commit.
VITE_API_URL=http://localhost:8787
# Comma list of app flags to force on, e.g. everything the Worker has on:
VITE_DEFAULT_FLAGS=communities,discussions,vault_modes,leaderboards,insights,moderation_tools,progression,notifications,chat,chat_dms,chat_groups,profiles,tournaments,developer_portal,embed_widget,sharing,referrals
`;
for (const [file, body] of [
  ["workers/platform/.dev.vars", devVars],
  ["app/.env.local", appEnv],
]) {
  if (existsSync(file)) console.log(`kept   ${file} (already there)`);
  else (writeFileSync(file, body), console.log(`wrote  ${file}`));
}
console.log("\nNext: npm ci && npm run db:migrate:local -w @safecrack/platform");
console.log("Then: npm run dev -w @safecrack/platform   (API on :8787)   and   cd app && npm run dev");
