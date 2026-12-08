# Secrets inventory (names only)

Last reviewed 2026-12-07 by workstream security-compliance. **This file lists names. It never holds a value.** If you need to write a value down, you are in the wrong file.

Where values live: Cloudflare Worker secrets (`wrangler secret put`, Safecrack's own login under `~/.config/safecrack-cf`, never Isaac's default login), the crank's Railway variables, GitHub Actions secrets, and `~/.config/solana/` on Heris's machine. Locally, Worker secrets sit in the gitignored `.dev.vars`. gitleaks (`.gitleaks.toml`) runs in CI and blocks a keypair array or a base58 key in a commit.

`scripts/check-secrets.mjs` reads the table below. `--offline` (runs in CI) checks that every secret named in `workers/platform/src/lib/env.ts` is listed here. `--env staging` or `--env production` (run by the orchestrator) compares the real `wrangler secret list` names with it.

<!-- secrets:start -->
| name | holder | required | blast radius if leaked | rotation |
|---|---|---|---|---|
| `HOT_KEY` | platform Worker | yes | Pays fees and holds the faucet float (SOL and play-USDC, devnet). An attacker can drain the float and relay free transactions. It cannot mint (the hot key is not the mint authority) and cannot touch the program upgrade authority. | New wallet via `scripts/platform-hot-key.mjs`, fund it, `wrangler secret put HOT_KEY`, move the leftovers. No previous-value window: the old wallet stays valid on chain, only the Worker stops using it. |
| `RPC_URL` | platform Worker | yes | The Helius API key inside the URL. An attacker spends our free Helius credits (1M a month). No funds. | New Helius key, `wrangler secret put RPC_URL`, delete the old key. |
| `NONCE_SECRET` | platform Worker | yes | Signs sign-in nonces. With it an attacker can craft a nonce the Worker accepts, but still needs the wallet's signature to sign in. | Set `NONCE_SECRET_PREVIOUS` to the old value, put the new one, wait 24 h, delete `_PREVIOUS`. |
| `NONCE_SECRET_PREVIOUS` | platform Worker | no | Same as `NONCE_SECRET`; only exists during a rotation window. | Delete it 24 h after the rotation. |
| `INDEXER_ADMIN_SECRET` | platform Worker | yes | Bearer token for `/api/v1/internal/indexer/*`: lets the holder trigger reindexing and backfills (costs RPC credits and D1 writes). Cannot change money or results. | `wrangler secret put`, update the local copy `scripts/reindex.mjs` reads. |
| `HELIUS_WEBHOOK_SECRET` | platform Worker | yes | Authenticates the Helius webhook. With it an attacker can push fake transaction notifications; the indexer re-reads the chain, so state stays correct, but they can waste work. | Set `HELIUS_WEBHOOK_SECRET_PREVIOUS`, put the new value, change the header in the Helius dashboard, wait 24 h, delete `_PREVIOUS`. |
| `HELIUS_WEBHOOK_SECRET_PREVIOUS` | platform Worker | no | Same as `HELIUS_WEBHOOK_SECRET`; only exists during a rotation window. | Delete it 24 h after the rotation. |
| `TURNSTILE_SECRET` | platform Worker | yes | Verifies Turnstile tokens. Production refuses the faucet without it. If leaked, bots can mint their own "passed" answers only by calling Cloudflare themselves with a valid token; the secret mainly protects the siteverify call. | Rotate the widget secret in the Cloudflare dashboard, then `wrangler secret put` right after. |
| `VAPID_PUBLIC_KEY` | platform Worker | no | Public by design (the browser needs it). | With the private key; every subscriber must re-subscribe, so avoid. |
| `VAPID_PRIVATE_KEY` | platform Worker | no | Lets the holder send Web Push messages to our subscribers as Safecrack. | `scripts/gen-vapid.mjs`, set both keys; existing subscriptions stop working. |
| `VAPID_SUBJECT` | platform Worker | no | A contact URL for push services. Not secret. | Edit when the contact changes. |
| `IP_HASH_SECRET` | platform Worker | no | Salts the daily IP hash used by abuse rules. Needed once `FEATURE_ABUSE_RULES` is on; until it is set the code falls back to a value derived from `NONCE_SECRET`, so rotating `NONCE_SECRET` also resets it. Leak: someone with a list of IPs could test which hashes match. IPs themselves are never stored. | `wrangler secret put IP_HASH_SECRET`; old hashes stop matching, which only resets "same network" memory. |
| `DISCORD_PUBLIC_KEY` | platform Worker | no | Public by design: verifies that Discord signed an incoming bot request. Not secret. | Copy the new key from the Discord developer portal, `wrangler secret put`. |
| `TELEGRAM_WEBHOOK_SECRET` | platform Worker | no | Proves a bot webhook call came from Telegram. A leak lets someone post fake bot commands, which only reach the bot's read-only answers. | New random value: set it in the Worker and in Telegram's `setWebhook`. |
| `TELEGRAM_BOT_TOKEN` | platform Worker | no | Lets the holder act as the Telegram bot. | `/revoke` in BotFather, `wrangler secret put` the new token. |
| `SENTRY_DSN` | platform Worker | no | Write-only ingest address. An attacker can send junk events. | New DSN key in Sentry, `wrangler secret put`. |
| `OTLP_*` | platform Worker | no | Grafana Cloud OTLP endpoint and token (observability-reliability). Write-only ingest; junk telemetry and quota use. | New token in Grafana Cloud, `wrangler secret put`. |
| `ALERT_WEBHOOK_URL` | platform Worker | no | A Discord-style webhook URL that receives alerts (observability-reliability). A leak lets someone post fake alerts into that channel. No funds, no data. | Delete the webhook in Discord or Telegram, make a new one, `wrangler secret put ALERT_WEBHOOK_URL`. |
| `CF_ANALYTICS_TOKEN` | platform Worker | no | Cloudflare API token with **Account Analytics: Read** only, for the quota meter. A leak lets someone read the account's usage numbers. It cannot change or deploy anything. | Create a new read-only token in the Cloudflare dashboard, `wrangler secret put CF_ANALYTICS_TOKEN`, delete the old token. |
| `WEBHOOK_MASTER_SECRET` | platform Worker | no | Every webhook endpoint's signing secret is derived from it (ADR 0028), so a leak lets an attacker forge signed webhook deliveries to every developer endpoint. No funds. Needed once `FEATURE_WEBHOOKS` is on. | `openssl rand -base64 48 \| npx wrangler secret put WEBHOOK_MASTER_SECRET`. There is no previous-value window: every developer must copy a fresh endpoint secret, so announce it first. |
| `OPS_KEY` | crank (Railway) | no | The ops wallet (`4wfxWP5b…`): pays rent for rounds and runs settlement. Holds devnet SOL. **Not on the platform Worker** (checked: no reference to it under `workers/platform`; only `ops/lib.mjs` and `ops/start.mjs` read it). | Fund a new wallet, update Railway, move funds. Moving the on-chain resolver role needs a program instruction call by the current authority. |
| `RPC_URLS` | crank (Railway) | no | Comma-separated RPC endpoints with keys, for crank failover. | As `RPC_URL`. |
| `CLOUDFLARE_API_TOKEN` | GitHub Actions | no | Deploys the Worker (when the deploy workflow exists). Scope it to this account's Workers, D1 and KV only, never the whole account. | Create a new scoped token, update the GitHub secret, delete the old one. |
| `GITHUB_TOKEN` | GitHub Actions | no | Created per run by GitHub and limited by each workflow's `permissions`. All workflows here use `contents: read` unless they need more. | Automatic. |
<!-- secrets:end -->

## Rules

1. **Names only here.** No values, not even partial, and no example values that look like keys (gitleaks would flag them).
2. **Previous-value window: 24 hours.** `NONCE_SECRET_PREVIOUS` and `HELIUS_WEBHOOK_SECRET_PREVIOUS` are accepted next to the current value, so a rotation never signs anyone out of a half-finished sign-in or drops a webhook retry. Code: `workers/platform/src/security/rotation.ts`, proof: `workers/platform/test/security/secret-rotation.test.ts`. After 24 h delete the `_PREVIOUS` secret.
3. **Not in the app bundle.** Anything with a `VITE_` prefix is public. `VITE_POSTHOG_KEY` is a public ingest key by design; nothing else belongs there.
4. **Not in logs.** The Worker logger prints request ids and counts. Never log a header, cookie, tx body or key.
5. **The admin guard is a signature, not a password.** There is no admin password. Admin routes need a session signed in within the last 10 minutes (`FEATURE_ADMIN_FRESH_SIGNIN`, ADR 0036 section E) and write an `admin_audit` row. `ADMIN_WALLETS` is a plain var of public addresses.
6. **Rotation is printed, not run.** `node scripts/rotate-secrets.mjs <NAME> [env]` prints the steps. It touches nothing.

## Checking

```
node scripts/check-secrets.mjs --offline        # CI: inventory vs workers/platform/src/lib/env.ts
node scripts/check-secrets.mjs --env staging    # orchestrator: inventory vs `wrangler secret list` names
```

Only names are read. The orchestrator runs the online check after every deploy-day change to secrets.
