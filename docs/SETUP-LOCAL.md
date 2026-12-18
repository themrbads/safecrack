# Run Safecrack on your own machine

You do not need anyone's real secrets to develop. A script makes throwaway local ones.

1. Install Node 22 and `npm ci` in the repo root. (Rust 1.89, Solana CLI 4.4.x and Anchor 1.2.2 only if you touch `programs/`.)
2. `node scripts/setup-local.mjs` writes two git-ignored files:
   - `workers/platform/.dev.vars` (Worker secrets, all random)
   - `app/.env.local` (`VITE_API_URL`, `VITE_DEFAULT_FLAGS`)
3. Edit `.dev.vars`: set `RPC_URL` to a free Helius devnet URL (public devnet blocks `getProgramAccounts`), and `ADMIN_WALLETS` to your wallet if you need admin screens.
4. `npm run db:migrate:local -w @safecrack/platform`, then `npm run dev -w @safecrack/platform` (API on :8787) and `cd app && npm run dev`.
5. Tests: `npm test -w @safecrack/platform` (needs no secrets). Run single files, the full suite is slow.

Feature flags: the Worker flags (`FEATURE_*`) are in `workers/platform/wrangler.jsonc`; the app flags come from `VITE_DEFAULT_FLAGS`. Discussion images stay off (no R2).
The AI assistant uses the Cloudflare `AI` binding, which makes `wrangler dev` ask you to log in to Cloudflare. Skip it locally; the FAQ part works without it.

## Things that are NOT in the repo (ask Heris, use a password manager, never chat or git)

| What | Why you might need it |
|---|---|
| Cloudflare login for the `safecrack` account (`~/.config/safecrack-cf`, `CLOUDFLARE_ACCOUNT_ID`) | deploy staging or production |
| Production and staging Worker secrets (`NONCE_SECRET`, `HELIUS_WEBHOOK_SECRET`, `INDEXER_ADMIN_SECRET`, `HOT_KEY`, `RPC_URL`, `TURNSTILE_SECRET`) | only to debug the live sites; names are in `workers/platform/src/lib/env.ts` |
| Ops/crank keypair (`~/.config/solana/`, `SAFECRACK_OPS_KEY`) and the funded crank wallet | run or fix the crank, create vault pools |
| Cloudflare Turnstile site key (`VITE_TURNSTILE_SITE_KEY`) | production app build (the human check) |
| Bot tokens (`TELEGRAM_BOT_TOKEN`, Discord keys), PostHog and Sentry keys | features that call those services; they skip quietly without them |

## Deploying (only with the Cloudflare login)

Always migrate before deploying. Staging uses `--env staging`.

```
cd app && VITE_DEFAULT_FLAGS="<flags>" VITE_TURNSTILE_SITE_KEY=<site key> npm run build
cd ../workers/platform
npx wrangler d1 migrations apply DB --remote        # add --env staging for staging
npx wrangler deploy                                  # add --env staging for staging
```

Production is https://safecrack.playsafecrack.workers.dev, staging https://safecrack-staging.playsafecrack.workers.dev.
