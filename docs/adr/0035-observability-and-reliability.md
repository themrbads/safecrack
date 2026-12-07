# 0035. Observability and reliability: errors, health, uptime, backups, Terraform, Cloudflare extras

- Status: accepted (2026-12-06)
- Decides: tracker rows P17.01–10, F17.5.01–07, F11.9.01–10, and the Part 12 `evaluate` rows F12.6.06 (error monitoring), F12.6.07 (performance monitoring), F12.6.11 (monitoring), F12.9.01 (GitHub Actions), F12.9.03 (Terraform)
- Deciders: observability-reliability workstream, under ADR 0001 (free platform) and ADR 0002 (D1 conventions)
- Research: [error-tracking-free](../research/error-tracking-free.md), [backups-without-r2](../research/backups-without-r2.md), [uptime-and-status](../research/uptime-and-status.md), [cloudflare-extras](../research/cloudflare-extras.md), [otel-grafana](../research/otel-grafana.md), [terraform-free-state](../research/terraform-free-state.md)
- Code: `workers/platform/src/observability/`, `workers/platform/src/routes/health.ts`, `workers/platform/migrations/0038_observability.sql`, `.github/workflows/`, `scripts/`, `infra/terraform/`, `docs/ops/`

## Context

Safecrack runs on free tiers with no card. When something breaks, a free tier gives us no pager and no support line, so the system has to tell us. It also has to survive a bad deploy, a lost database and a quota that runs out in the middle of a busy day, and we must be able to show how we know. Every part has to cost $0 and fit the Worker's 10 ms of CPU and 50 subrequests.

## Decision 1: Worker errors (P17.06, F12.6.06)

One helper, `reportError(env, ctx, err, tags)`, called from Hono's `onError`, the cron jobs, the queue consumer and the indexer step. With `FEATURE_ERROR_REPORTING` on it sends the error to **Sentry** when `SENTRY_DSN` is set, otherwise to **PostHog** as a `$exception` event when `POSTHOG_KEY` is set, otherwise nowhere (the structured log line stays, and Workers Logs keeps it 7 days).

- Sentry's Developer plan is 5,000 errors; the notes could not confirm whether sign-up needs a card. So Sentry is optional, never required. PostHog's 100,000 `$exception` events a month is the default sink.
- Redaction before anything leaves the Worker: wallet addresses and signatures, emails, bearer tokens, hex blobs and query strings. No request bodies, no headers, no wallet lists.
- At most 20 reports a minute per isolate and one per fingerprint a minute, so a failing loop spends a few subrequests, not hundreds.
- Every error response already carries `requestId` and an `x-request-id` header; the app's error screen shows it so a player can quote it.

## Decision 2: health, SLIs and alerts (P17.04, F12.6.11)

- `GET /api/v1/health` stays a constant answer. `GET /api/v1/health/deep` (flag `FEATURE_STATUS`) checks database, cache, RPC, indexer lag, oracle freshness, the crank heartbeat, live-room reachability, the event queue and the background jobs, with at most six subrequests, remembered 30 s per isolate. States are `ok | degraded | down | unknown`; a failed database, RPC or settlement is `down` overall, anything else `degraded`.
- A cron job (`health-sampler`) writes one `health_samples` row a minute (raw numbers, so thresholds can change without rewriting history) and one daily total. Quiet minutes read only D1 (2 calls). Every fifth minute runs the live probes and carries their result forward. The status page reads those rows and never probes, so a crowd costs one cached D1 batch a minute per isolate.
- SLOs and the error budget are in `docs/ops/slos.md`. Burn alerts use two windows (1 hour with 5 minutes, 6 hours with 30 minutes), so a short blip and a long smoulder are both caught without paging on noise.
- Alerts go out once per change of state, to free channels only: the in-app inbox and Web Push of every `ADMIN_WALLETS` wallet through `notify()`, an optional Discord-style webhook (`ALERT_WEBHOOK_URL`), and the uptime workflow's GitHub issue.
- **Quota meter and shedding.** Cloudflare's GraphQL Analytics API (an `Account Analytics: Read` token, free) is the only exact source of "used today". The sampler asks every 15 minutes. At 70% an alert goes out. From 85% the trending and leaderboard cron jobs stop. 90% and 95% exist as levels 3 and 4, but presence and polling do not check `isShed()` yet, so they pause nothing (a follow-up wires them). Without a token the meter reads "unknown" and nothing is shed automatically; `SHED_LEVEL` forces a level by hand. Unverified until a token exists: the GraphQL filter field names (a wrong name makes the whole call fail, which reads as "unknown", never as an outage).

## Decision 3: uptime (P17.04)

The game cannot watch itself from inside Cloudflare. Two outside probes: **UptimeRobot** free (50 monitors, 5-minute checks, a status page, no card per its pricing page; Heris signs up) and a **GitHub Actions** probe every 30 minutes at odd minutes that opens one issue on failure. The brief said 15 minutes; 15 minutes would use about 2,880 Actions minutes a month, which costs more than the $12 monthly private-repo allowance if the repo goes private, so it is 30. A static `status.html` added to the existing GitHub Pages build checks health from the visitor's browser and says "cannot reach Safecrack" when the Worker is down. Cloudflare Health Checks have 0 checks on Free and are ruled out.

## Decision 4: backups and disaster recovery (P17.08, P17.09)

- Layer 1: **D1 Time Travel**, 7 days of point-in-time restore on Free, no setup.
- Layer 2: a nightly workflow runs `scripts/backup-d1.mjs`, which reads each app-data table through the D1 REST `/query` endpoint, encrypts with `age` (public key in the repo, private key offline with Heris) and uploads a 30-day Actions artifact. **Not `wrangler d1 export`**: the docs say it blocks other requests to the database and fails on databases with virtual tables, and migration 0014 creates the FTS5 table `posts_fts`.
- What is backed up is app data (profiles, social, discussions, communities, moderation, notification preferences). Chain-derived tables rebuild from the chain with `scripts/reindex.mjs`; sessions, nonces and rate-limit rows are not worth keeping. `docs/research/backups-without-r2.md` has the table-by-table list.
- **Known gap:** chat messages live in each `ChatRoom` Durable Object's own SQLite, outside D1, so neither layer covers them. Chat history is therefore treated as disposable in the DR plan, and `docs/ops/runbooks/restore.md` says so.
- R2 stays off (it needs a card). `BACKUP_TARGET=r2` is not built until that changes.
- `scripts/restore-drill.mjs` restores into a scratch D1 and checks counts and checksums, then rebuilds chain tables and compares to live. RTO and RPO from the drill go to `docs/ops/drills/`.

## Decision 5: CI/CD and Terraform (P17.01–03, P17.10, F12.9.01, F12.9.03)

- `deploy.yml` runs by hand (`workflow_dispatch`) or on a tag, behind a GitHub Environment `production` with a required approver: tests, then `db:migrate`, deploy, smoke test, and a rollback hint. Agents never run it.
- `infra/terraform/` uses the Cloudflare provider for D1, KV, Queues and Turnstile only; Workers scripts, secrets and DO migrations stay with wrangler. Neither `terraform` nor `tofu` is installed on Heris's machine and we do not download one: `plan` runs in GitHub Actions with a read-only token. State: a stateless drift check through `import` blocks is the plan; an age-encrypted state artifact is the fallback. HCP Terraform is out (card not confirmed). `apply` is only ever run by hand with Heris's own token.

## Decision 6: the Cloudflare extras (F11.9.01–10)

Used: Workers static assets (not Pages), CDN and DNS as they come with `workers.dev`, Turnstile (already used for the faucet), Wrangler, and the GraphQL Analytics API. Not used: **Access** (the setup page asks for payment details, which breaks the no-card rule; internal pages use `ADMIN_WALLETS` plus a session), **Hyperdrive** (no external Postgres), **Browser Rendering** and **Vectorize** (later, Wave 5, within their free allowances). OTLP export to Grafana Cloud is **not wired yet**: Free-plan availability of Workers' native export is unconfirmed, and Workers Logs is the fallback until Heris creates the destinations.

## Consequences

- Every new thing is behind `FEATURE_STATUS` or `FEATURE_ERROR_REPORTING`, off by default in every environment. With both off, the cron path is exactly the one that ran before.
- The sampler adds about 1,440 + 1,440 D1 writes a day (about 2.9% of the free 100,000), plus about 1,200 for job results, and 2 to 3 subrequests per tick (6 more every fifth minute).
- Things we chose not to do and what it costs us: no per-request tracing (logs only), no Access, no automatic restore (a human runs the runbook), and chat history is not backed up.
