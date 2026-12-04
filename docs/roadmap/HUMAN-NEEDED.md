# Things only Heris can do

This is the only list Heris needs to check. Agents add entries here instead of stopping. Each entry says what to do, how long it takes, and what the agents use until then.
Mark an item done with `[x]` and paste any key into the place it says (never into this file).

## Open

- [ ] **H0. Which Cloudflare account? (blocks every deploy).** Wrangler on this machine is logged into **"Info@isaacthecreator.com's Account"**, which is Isaac's. Nothing has been created or deployed there. Pick one:
  - (a) Use your own free Cloudflare account: run `npx wrangler logout`, then `npx wrangler login` with your own account. About 5 minutes.
  - (b) Isaac says Safecrack can live on his account. Tell the orchestrator so.
  Fallback until then: agents build and test locally with `wrangler dev`, and nothing is deployed.
- [ ] **H1. Free sign-ups and tokens (one sitting, about 30 min).** Skip any service that asks for a card.
  | Service | Why | Where the key goes | Fallback until done |
  |---|---|---|---|
  | Cloudflare (`npx wrangler login`) | deploy the Worker, D1, Durable Objects | browser login | nothing deploys to workers.dev |
  | **Helius API key — required** (already in Railway's `RPC_URL`) | every Worker needs it to read chain: public devnet RPC answers 403 to requests from Cloudflare Workers (they carry a `CF-Worker` header); also webhooks for the indexer | `wrangler secret put RPC_URL` (staging and prod) | none once deployed (Workers can't read chain without it); locally, `scripts/devnet-rpc-proxy.mjs` |
  | PostHog project API key | analytics, feature flags, error tracking | `VITE_POSTHOG_KEY` in GitHub repo variables | events are not sent |
  | Sentry (Developer plan) | frontend + Worker error tracking | `SENTRY_DSN` secret | PostHog error tracking |
  | Grafana Cloud free | OpenTelemetry traces and dashboards (Wave 7) | `OTLP_*` secrets | Workers logs only |
  | Discord bot token + app id | Discord bot (Wave 6) | `DISCORD_*` secrets | share links only |
  | Telegram bot token (@BotFather) | Telegram bot (Wave 6) | `TELEGRAM_BOT_TOKEN` secret | share links only |
  | npm account (`npm login`) | publish `@safecrack/sdk` (Wave 6) | local npm login | install from GitHub |
  | Privy (optional, free under 500 MAU) | email / Google sign-in with an embedded wallet | `PRIVY_APP_ID` | burner wallet + Phantom/Solflare |
- [ ] **H2. Devnet SOL top-ups** if `faucet.solana.com` needs a GitHub login or captcha: deployer `23qj8pTtJ3uq7N3P9mV4eLLnUD5adrb9od6GYTzadHgv` and the ops/relayer key. Agents say how much is needed when it comes up.
- [ ] **H4. Platform hot key and staging setup (about 10 min, after H0).** The platform Worker relays tickets and runs the faucet with its own key, not the crank's (ADR 0002). Agents couldn't do this: it needs the ops key and your Cloudflare login.
  1. `node scripts/platform-hot-key.mjs` on the machine with the ops key. It creates `~/.config/solana/safecrack-platform-hot.json`, sends it 0.25 devnet SOL and mints 20,000 play-USDC into it. Run it again to top up. The ops key needs about 0.3 SOL (see H2).
  2. In `workers/platform`: `npx wrangler d1 create safecrack-staging` and `npx wrangler kv namespace create CACHE --env staging`, then put both ids in `wrangler.jsonc` (the staging block).
  3. `npm run db:migrate:staging`, then `npx wrangler secret put HOT_KEY --env staging < ~/.config/solana/safecrack-platform-hot.json`, then `npx wrangler secret put RPC_URL --env staging` (the Helius URL; **required**, because public devnet refuses requests from Workers), then `openssl rand -hex 32 | npx wrangler secret put NONCE_SECRET --env staging` (required for sign-in; any random value).
  4. `npm run deploy:staging`, then `node ../../scripts/smoke.mjs https://<staging url>`.
  Optional on staging: a free Turnstile widget, then `wrangler secret put TURNSTILE_SECRET` (only once the app shows the widget). **Required on production:** with `ENVIRONMENT=production` and no `TURNSTILE_SECRET`, the faucet stays closed. Production also needs its own `HOT_KEY`, `RPC_URL` and `NONCE_SECRET`.
  Fallback until then: local `wrangler dev` with a public-devnet proxy. Reads, sign-in and building tickets work; the faucet and relayer fail because the local key has no funds. The live game still runs on Railway.
- [ ] **H5. Helius webhook for the indexer (about 5 min, after H0, H1 and H4).** So vault pages and tickets update within seconds instead of within a minute. In the Helius dashboard: Webhooks → New webhook → type **Raw**, network **Devnet**, transaction type **Any**, account address `67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n`, webhook URL `https://<your worker>.workers.dev/api/v1/internal/helius`, auth header = a long random string. Put the same string in the Worker with `npx wrangler secret put HELIUS_WEBHOOK_SECRET` (from `workers/platform`). Details: `docs/research/helius-webhooks.md`.
  Fallback until then: the Worker's cron polls the chain every minute (needs `RPC_URL` from H1).
- [ ] **H3. Hackathon submission (Tue 8 Dec, before 10:00 pm Lagos):** record the voice-over for the drafted 3-minute video, then submit the drafted write-up.

## Not possible at $0 (decided, fallbacks in place)

- **Email to players** (welcome, weekly summaries): Resend and similar need a verified domain we own, and `workers.dev` can't be verified. Fallback: in-app + Web Push. Unblocks the moment a domain exists (about $10 a year).
- **Posting through the X API**: no free tier. Fallback: share-intent links (free, already the plan).
- **Blinks unfurling on X**: needs Dialect's registry, which you join by emailing them. An agent will draft the email; sending it is H-item work when that workstream reaches it. Blinks work on dial.to without it.
- **Cloudflare R2** (profile images, share cards, exports): turning R2 on needs a payment method on file, even to stay inside the free tier. Fallback: D1 for small data, Workers static assets for fixed images, and images rendered on request and cached for share cards. Revisit if Heris ever adds a card.

## Done

_(nothing yet)_
