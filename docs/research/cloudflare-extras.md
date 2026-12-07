# Cloudflare extras: Pages, CDN, DNS, Turnstile, Access, Browser Rendering, Vectorize, Hyperdrive, Analytics, Wrangler

Written 2026-12-06 by workstream observability-reliability. Tracker rows F11.9.01 to F11.9.10. Config: `workers/platform/wrangler.jsonc`. Free-plan rule: `docs/adr/0001-free-platform-choices.md`.

## The problem

The roadmap lists ten more Cloudflare products. For each one we need a plain answer: do we use it, what is the free limit, and does it need a card. We also need a way to read our own daily usage (requests, D1 rows, Durable Object requests, queue operations) so the quota meter can warn before a free cap stops the game.

## How it works

### Ten rows

| Row | Product | Use? | Free limit (as read) | Card? | Why |
|---|---|---|---|---|---|
| F11.9.01 | Pages | **No** | 500 builds a month, 20,000 files a site, 25 MiB a file, 100 custom domains a project. Pages Functions count against the Workers request quota. | unconfirmed | We serve the app with Workers static assets (below). Same free quota, one deploy. |
| F11.9.02 | CDN | **Only with a custom domain** | Free plan "provides free SSL, CDN, DDoS protection". Bandwidth cap not stated on the page read. | unconfirmed | We run on `workers.dev`, which has no zone of ours. Cache rules only apply once we add a domain. |
| F11.9.03 | DNS | **Not yet** | "Available on all plans". Record cap not stated. | unconfirmed | Needed only when a custom domain is added. |
| F11.9.04 | Turnstile | **Yes (already)** | 20 widgets an account, 10 hostnames a widget, unlimited challenges, analytics look-back 7 days. "Any hostname" widgets, ephemeral IDs and no-branding are not on Free. | no (see `turnstile-rate-limits.md`; the plans page does not mention cards) | Guards the faucet. Terraform can own the widget. |
| F11.9.05 | Access (Zero Trust) | **No** | Free plan: 50 custom applications an account (official). "50 users" is **not confirmed on an official page**; only third-party sites say it. | **Yes, payment details** (see below) | Breaks the no-card rule. Use an admin secret instead. |
| F11.9.06 | Browser Rendering ("Browser Run") | **Later, maybe** (share cards) | Workers Free: 10 minutes of browser time a day, 3 concurrent browsers, 1 new browser every 20 s, REST API 1 request every 10 s (then HTTP 429). | unconfirmed | Fine for a few share images, not for a feed. Cache each image. |
| F11.9.07 | Vectorize | **Wave 5 (AI search), when needed** | Free: 100 indexes, 1,000 namespaces an index, 30 million queried and 5 million stored vector dimensions a month, max 1,536 dimensions, 10 KiB metadata a vector. What happens past the monthly allowance on Free: **not stated**. | unconfirmed ("free tier will always include" prototyping) | At 768 dimensions, 5 million stored dimensions is about 6,500 vectors and 30 million queried is about 39,000 queries a month (our arithmetic). Small, so keep only what search needs. |
| F11.9.08 | Hyperdrive | **No** | On the Free plan; 100,000 queries a day; failures past it. | no new cost | It pools connections to an external Postgres or MySQL. We have none (D1 only). |
| F11.9.09 | Analytics | **Yes, for the quota meter** | See the meter section. Web Analytics: "available on all plans", works without changing DNS. | no (nothing asks for one) | Gives our own usage numbers and page views. |
| F11.9.10 | Wrangler CLI | **Yes (already)** | Free. Install locally and pin: `npm i -D wrangler@latest`. Needs a supported Node line and, on Linux, glibc 2.35 or newer. | no | Our deploy tool. Newest version number: not confirmed. |

### Pages or Workers static assets

Requests to static assets are "free and unlimited". Requests that match `run_worker_first` (we use `/api/*` and `/play/*`) always run the Worker and count toward the 100,000 a day. If the daily cap is hit, those routes answer **429** instead of assets, while plain asset requests keep being served. Storing assets costs nothing. Free Worker limits: 20,000 files a version and 25 MiB a file. Not confirmed: whether the `single-page-application` fallback to `index.html` counts as a free asset request. One note: a `Range` header returns the full file, not `206`.

### Access and the card

Cloudflare's setup page says to finish onboarding by "selecting a subscription plan and entering your payment details", and for the Free plan "this step is still needed but you will not be charged". That is a payment method on file, so Access is **out**. For internal pages we keep the existing pattern: a long random secret in a header (`INDEXER_ADMIN_SECRET`), compared in constant time. If someone later adds a card on purpose, Access can protect the `workers.dev` URL; that stays in HUMAN-NEEDED.

### What happens at the free caps

| Product | When the daily limit is hit |
|---|---|
| Workers requests (100,000 a day, reset 00:00 UTC) | Cloudflare returns **error 1027**. Fail-open routes skip the Worker; fail-closed routes show the 1027 page. The page I read does not mention 1015. |
| Workers CPU (10 ms) | Error **1102**, outcome `exceededCpu`. |
| Subrequests | 50 an invocation, 1,000 to internal services. |
| D1 (5M rows read, 100k rows written a day) | "You will not be able to run queries against D1" until 00:00 UTC. Clients get a "daily limit exceeded" error. Storage cap 5 GB. |
| Durable Objects (100,000 requests a day, 13,000 GB-s, 5M rows read, 100k rows written) | "Further operations of that type will fail with an error." |
| Workers Logs and traces | From 2026-12-01 the Free plan has a 0.5 GB a day shared allowance; ingestion stops at the cap and resumes at 00:00 UTC. |

### The quota meter: where the numbers come from

All four numbers are in the **GraphQL Analytics API** (`https://api.cloudflare.com/client/v4/graphql`). One API token with the **Account Analytics Read** permission is enough. Account-scoped queries take one account.

| Number | Dataset and fields |
|---|---|
| Workers requests, errors, subrequests | `workersInvocationsAdaptive`: `sum { requests errors subrequests }`, `quantiles { cpuTimeP50 cpuTimeP99 }`, grouped by `datetime`, `scriptName`, `status` |
| D1 rows read and written | `d1AnalyticsAdaptiveGroups`: `sum { rowsRead rowsWritten }`, by `date`, `databaseId` |
| Durable Object requests | `durableObjectsInvocationsAdaptiveGroups`: `sum { requests }`. Rows read and written are **not documented** on the page I read. |
| Queue operations, backlog | `queueMessageOperationsAdaptiveGroups`: `billableOperations`; `queuesBacklogAdaptiveGroups`: `messages` (the docs spell this name two ways, so check the schema). |

Rules: 300 GraphQL queries per 5 minutes per user. Adaptive datasets keep at least 31 days. Worker metrics: up to 3 months back, in one-week steps; D1 metrics: 31 days. The dashboard shows requests, errors, subrequests and CPU quantiles per Worker. Not confirmed: whether every dataset above is open to a Free account (only `httpRequestsAdaptiveGroups` and `firewallEventsAdaptive` are confirmed open), how fresh the numbers are, and the Free time-range limits (they are read from the Settings node).

**Analytics Engine** is the second source. The Workers Free plan lists **100,000 data points written a day** and **10,000 read queries a day**, so it does not need a paid plan. Today "you will not be billed". A data point holds up to 20 blobs, 20 doubles and 1 index (96 bytes); at most 250 data points per invocation; data kept 3 months. It is read through `https://api.cloudflare.com/client/v4/accounts/{account_id}/analytics_engine/sql` with the same token permission. Not confirmed: whether a write counts as a subrequest.

## Limits

The per-product limits are in the ten-row table, the cap table and the meter tables above. The ones the meter watches: Workers 100,000 requests a day, D1 5M rows read and 100k written, Durable Objects 100,000 requests, queues 10,000 operations (from ADR 0001; the Queues page was not re-read), GraphQL 300 queries per 5 minutes, Analytics Engine 100,000 writes and 10,000 reads a day.

## Alternatives

- **Zero Trust Access:** a header secret (chosen); GitHub-protected static page.
- **Share cards:** Browser Rendering later; or draw an SVG in the Worker (not researched here).
- **Quota numbers:** own counters in KV or D1 (cost D1 writes) as a fallback to the GraphQL read.
- **Pages:** nothing to gain over Workers static assets.

## How it fits Safecrack

The sampler job can run one GraphQL query every 5 minutes (one subrequest, 288 a day), store the result in a single `health_samples` row, and compare it with the free caps: alert at 70%, shed work at 85%. The query itself is a Workers request that is counted too, which is tiny. Add a `CF_ANALYTICS_TOKEN` secret (Account Analytics Read only). Probes against `workers.dev` should send a normal browser-like `User-Agent`: Browser Integrity Check cannot be turned off there and returns error 1010 to default library user agents.

## Recommended decision

1. Keep Workers static assets. Do not use Pages.
2. Do not use Access (payment details needed). Use the admin secret.
3. Skip Hyperdrive. Defer Browser Rendering and Vectorize to the waves that need them, with caching.
4. Quota meter: GraphQL Analytics read with an Account Analytics Read token, every 5 minutes, with Analytics Engine counters as the fallback. Heris checks once that a Free account can read all four datasets (HUMAN-NEEDED, 5 minutes).
5. Treat 429 and 1027 as the "cap hit" signal in the app banner.

## Sources (all read 2026-12-06)

All under https://developers.cloudflare.com/ unless noted:

- `workers/platform/limits/`, `workers/static-assets/billing-and-limitations/`, `pages/platform/limits/`
- `d1/platform/limits/`, `d1/platform/pricing/`, `durable-objects/platform/pricing/`
- `cloudflare-one/setup/`, `cloudflare-one/account-limits/` (the 50-user figure came only from third-party pages, not confirmed)
- `browser-rendering/platform/limits/`, `browser-rendering/platform/pricing/`
- `vectorize/platform/limits/`, `vectorize/platform/pricing/`, `hyperdrive/platform/pricing/`
- `turnstile/plans/`, `observability/pricing/`, `web-analytics/`, `dns/`
- `workers/configuration/routing/workers-dev/`, `workers/wrangler/install-and-update/`
- `analytics/graphql-api/limits/`, `analytics/graphql-api/getting-started/authentication/api-token-auth/`, `analytics/graphql-api/tutorials/querying-workers-metrics/`
- `workers/observability/metrics-and-analytics/`, `d1/observability/metrics-analytics/`, `durable-objects/observability/metrics-and-analytics/`, `queues/observability/metrics/`
- `analytics/analytics-engine/pricing/`, `.../limits/`, `.../get-started/`
- https://www.cloudflare.com/plans/free/
