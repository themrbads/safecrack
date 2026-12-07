# Things only Heris can do

This is the only list Heris needs to check. Agents add entries here instead of stopping. Each entry says what to do, how long it takes, and what the agents use until then.
Mark an item done with `[x]` and paste any key into the place it says (never into this file).

## Open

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
- [ ] **H5. Helius webhook for the indexer (about 5 min, after H0, H1 and H4).** So vault pages and tickets update within seconds instead of within a minute. In the Helius dashboard: Webhooks → New webhook → type **Raw**, network **Devnet**, transaction type **Any**, account address `67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n`, webhook URL `https://safecrack-staging.playsafecrack.workers.dev/api/v1/internal/helius`, auth header = the staging value already set on the Worker, saved on this machine in `~/.config/safecrack-cf/secrets/staging-HELIUS_WEBHOOK_SECRET` (copy it from that file into Helius; don't paste it anywhere else). Details: `docs/research/helius-webhooks.md`.
  Fallback until then: the Worker's cron polls the chain every minute (needs `RPC_URL` from H1).
- [ ] **H3. Hackathon submission (Tue 8 Dec, before 10:00 pm Lagos):** record the voice-over for the drafted 3-minute video, then submit the drafted write-up.

- [ ] **H-W3. Wave 3 setup (about 10 min, orchestrator or Heris).** (1) R2 bucket `safecrack-files` for discussion images (10 GB free, but R2 may ask for a payment method on file: only do it if Heris agrees; see the R2 note below). Fallback: `discussions_images` stays off and posts are text and links only. (2) Web Push keys: run `node scripts/gen-vapid.mjs` (written by the `notifications` session; it prints a key pair and writes nothing) and set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` as Worker secrets for staging and production, then deploy (the `PushSender` Durable Object migration `v3` and D1 migrations `0012` and `0022` come with it; `VAPID_SUBJECT` is required, with no default, and push stays off without it), then turn on the Worker vars `FEATURE_NOTIFICATIONS` and `FEATURE_PUSH` and the PostHog flags `notifications` and `web_push`. Fallback: in-app inbox only, no push (the app hides "Turn on alerts" and the Worker answers 404 until the vars are on).
- [ ] **H-COMM. Turn communities on (about 2 min, when the orchestrator has deployed PR #35).** Create the PostHog feature flag `communities` (off for everyone, on for Heris first) and leave the Worker var `FEATURE_COMMUNITIES` unset (on) in staging, `off` in production until ready. Nothing else: no new secret or remote resource. Fallback until then: the community pages show the "coming soon" placeholder and the API answers 404 where the var is `off`.

- [ ] **H-MOD. First moderators (about 2 min, after deploy).** Set the Worker var `ADMIN_WALLETS` (plain var, not a secret) to Heris's wallet address in `workers/platform/wrangler.jsonc` for staging and production. That wallet can then open `/play/mod?flags=moderation_tools` and add other moderators through `PUT /api/v1/admin/moderation/moderators/<wallet>`. Also turn on the PostHog flag `moderation_tools` for Heris only. Fallback: nobody can moderate, the heuristics still hold and block spam.
- [ ] **H-VM. Vault modes on devnet (orchestrator, with the ops key; about 15 min of commands, then ~1h15 of waiting).** Agent sessions don't use the ops key. In order: apply D1 migrations `0009_vault_modes` and `0020_rounds_open_by_pool`; set Worker vars `ADMIN_WALLETS=4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti` (the ops wallet) and, when ready to show it, `FEATURE_MODES=on`; then run the create and canary commands in `docs/research/vault-modes-canary.md` and copy the signatures into its table. Railway's crank `RPC_URL` is Helius today; with mode pools the crank alone passes Helius's free 1M credits a month. **Do not touch the Railway env until the crank with `RPC_URLS` failover is deployed and `scripts/rpc-soak.mjs` has passed** (ADR 0012 G, `docs/research/vault-modes-canary.md`); then set `RPC_URLS` (public devnet first, Helius second) and `MODES_STATUS_URL` for the crank only, and leave the relayer's `RPC_URL` alone. Mode rounds cost rent (ADR 0012 F). The crank wallet was below its 2 SOL mode floor on Dec 5. Add 1 free devnet SOL to `4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti` before enabling modes so the classic game keeps its reserve.
  Fallback until then: only the classic vault runs; the `vault_modes` flag is off and `GET /api/v1/modes` answers 404.

- [ ] **H-OBS. Observability and recovery (observability-reliability; about 60 min in total, any order, none blocks the game).** Everything is off by default (`FEATURE_STATUS`, `FEATURE_ERROR_REPORTING`, PostHog flag `status_page`); turn them on at staging first. Each step says what runs until it is done.
  - **Turn it on (2 min, after the orchestrator deploys this PR and applies migration `0038_observability`).** Set Worker vars `FEATURE_STATUS=on` (and `FEATURE_ERROR_REPORTING=on`), create the PostHog flag `status_page` (off, then on for Heris). Until then `/status` shows "coming soon" and `GET /api/v1/status` answers 404.
  - **GitHub variable `STATUS_URL` (1 min):** the Worker URL. Until then the uptime probe skips itself.
  - **GitHub Environments `staging` and `production` (5 min):** required reviewer on `production`, secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (Heris's own account, never Isaac's), variable `BASE_URL`, optional secret `SMOKE_RPC_URL`. Until then deploys are by hand with wrangler.
  - **Backups (10 min):** a D1 *Read* token as secret `CF_D1_READ_TOKEN`, secret `CLOUDFLARE_ACCOUNT_ID`, variable `D1_DATABASE_ID`, and the `age` public key as variable `AGE_PUBLIC_KEY` (`age-keygen`; the private key stays offline with Heris). First prove on a scratch database that the Read token refuses writes. Until then the nightly job skips itself and only D1 Time Travel (7 days) protects the data. Chat history is not covered (it lives in Durable Objects).
  - **First real restore drill (20 min, after the first nightly backup exists):** run `node scripts/restore-drill.mjs --remote`, then `scripts/reindex.mjs`, and paste RTO/RPO into `docs/ops/drills/`. Until then only the local drill (2026-12-07) exists.
  - **Terraform drift check (15 min):** a read-only token, secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, variables `TF_VARS` (from `infra/terraform/terraform.tfvars.example`) and `TF_IMPORT_IDS`. Until then there is no drift check; `apply` is only ever by hand.
  - **UptimeRobot free sign-up (5 min, no card):** one monitor on `/api/v1/health`, and point its status page at the same URL. Until then only the GitHub probe watches from outside.
  - **Quota meter token (3 min):** a Cloudflare `Account Analytics: Read` token as Worker secret `CF_ANALYTICS_TOKEN` plus `CF_ACCOUNT_ID`. Until then the meter reads "unknown" and nothing is shed automatically (`SHED_LEVEL` forces a level by hand).
  - **Alerts (optional, 5 min):** Worker secret `ALERT_WEBHOOK_URL` (a Discord or Telegram webhook). Until then alerts go to the in-app inbox and Web Push of `ADMIN_WALLETS`, and the GitHub issue.
  - **Optional error and trace sinks:** `SENTRY_DSN` (only if sign-up needs no card) and Grafana `OTLP_*` secrets. Until then errors go to PostHog `$exception` events, or just the structured logs.
  - **Staging load run (15 min):** `LOAD_TARGET=<staging url> node scripts/load-run.mjs all` (capped at 5% of each daily quota), then fill the "Measured" table in `docs/ops/capacity.md`. Until then capacity numbers are estimates.

## Not possible at $0 (decided, fallbacks in place)

- **Email to players** (welcome, weekly summaries): Resend and similar need a verified domain we own, and `workers.dev` can't be verified. Fallback: in-app + Web Push. Unblocks the moment a domain exists (about $10 a year).
- **Posting through the X API**: no free tier. Fallback: share-intent links (free, already the plan).
- **Blinks unfurling on X**: needs Dialect's registry, which you join by emailing them. An agent will draft the email; sending it is H-item work when that workstream reaches it. Blinks work on dial.to without it.
- **Cloudflare R2** (profile images, share cards, exports): turning R2 on needs a payment method on file, even to stay inside the free tier. Fallback: D1 for small data, Workers static assets for fixed images, and images rendered on request and cached for share cards. Revisit if Heris ever adds a card.

## Done

- [x] **H2. Devnet deployer top-up (Dec 4).** Heris completed the faucet verification. The balance increased by 0.5 devnet SOL and the program upgrade finalized. The deployer's temporary upload buffer was closed. The separate crank wallet remains in use for the classic game.

- [x] **H0. Cloudflare account** (2026-12-04): Heris's own free account `a833b375…`, logged in under a separate wrangler config (`~/.config/safecrack-cf`, picked up through gitignored `.env` files). The default wrangler login on this machine is Isaac's; never use it for Safecrack.
- [x] **H4. Platform hot key and staging setup** (2026-12-04): hot key `Gce2z3Hu37x5z8GEe2DJtKx4SdJPA9csAgE69tCokCGv` funded (0.25 SOL, 20,000 play-USDC); staging D1/KV/queue created and migrated (0001–0003); secrets HOT_KEY, NONCE_SECRET, RPC_URL, INDEXER_ADMIN_SECRET, HELIUS_WEBHOOK_SECRET set; `scripts/smoke.mjs` passed against staging. Production resources exist but production isn't deployed yet.
