# OpenTelemetry from Workers to Grafana Cloud

Written 2026-12-06 by workstream observability-reliability. Config: `workers/platform/wrangler.jsonc` (`observability`). Brief: `docs/roadmap/briefs/observability-reliability.md`, research item 5.

## The problem

Workers Logs keeps logs for a short time and only inside Cloudflare. We want traces and logs somewhere we can search, chart and alert on, without a card and without spending Worker CPU or subrequests (10 ms CPU, 50 subrequests an invocation).

## How it works

Cloudflare Workers can export **traces and logs** (not metrics) to any OTLP-over-HTTP receiver. The Worker code does not send anything. The platform does the export.

1. In the dashboard: Observability > Destinations > Add destination. Set a name, a type (Traces or Logs), the OTLP endpoint and custom headers. Make one destination for traces and one for logs. Cloudflare sends a test export before saving.
2. In `wrangler.jsonc`, reference the destination **names**, then redeploy:

```jsonc
"observability": {
  "enabled": true,
  "traces": { "enabled": true, "destinations": ["grafana-traces"], "head_sampling_rate": 0.05, "persist": false },
  "logs":   { "enabled": true, "destinations": ["grafana-logs"],   "head_sampling_rate": 0.6,  "persist": false }
}
```

Each name must match a destination made in the dashboard. Destinations can also be managed through the API at `/accounts/{account_id}/workers/observability/destinations` (GET and POST).

3. Data "may take several minutes" to arrive. The dashboard shows "Last: n minutes ago", "Never run" or "Error" per destination.

### Grafana Cloud side

- Endpoint: `https://otlp-gateway-<REGION>.grafana.net/otlp`. Cloudflare wants the full signal path: append `/v1/traces` or `/v1/logs`. Copy the real host and region from your stack's OpenTelemetry tile.
- Auth: a header named `Authorization` whose value is the `Basic ...` string from Grafana's `OTEL_EXPORTER_OTLP_HEADERS`. How that string is built (instance ID and token, base64) and which token scope it needs: **not confirmed** on the pages I read.
- Format: Cloudflare sends JSON, not binary OTLP (binary is not supported). Grafana's page does not say whether it accepts JSON; Cloudflare's own Grafana guide lists it as a working destination.

### Where the secrets live

The auth header is stored **in the Cloudflare destination**, not in the Worker. So no `OTLP_*` Worker secret is needed for native export, and the code never sees it. The brief's "wire only when `OTLP_*` secrets exist" becomes: wire only when the two destinations exist. Heris creates them (HUMAN-NEEDED: Grafana sign-up, then two destinations, about 10 minutes). Until then leave `traces` and `logs` out of the config. What happens if a config names a destination that does not exist: **not confirmed**, so never commit names that are not made yet.

### Subrequests and CPU

The docs I read say nothing about export counting as subrequests or CPU. Because the platform exports, our code makes no `fetch`, so I expect no effect, but that is **not confirmed**. Sampling is "head-based, so untraced requests add no tracing overhead". Check once after enabling: compare `subrequests` in the Workers metrics before and after.

### Free-plan availability: unconfirmed

No page I read says OTel export, traces or destinations are Paid-only, and the Workers pricing page does not mention them. The Cloudflare Observability pricing page says Workers Logs and Workers Traces share the Free allowance (below). But no page states "available on Free" in words. Treat as **unconfirmed** until Heris adds the first destination on our Free account. The export feature is **beta**; metrics export is not available.

### Cloudflare's own allowance (from 2026-12-01)

Free plan: 0.5 GB a day of ingestion shared by Workers Logs and Traces, 7 days of retention, extra ingestion "not available". At the cap, Cloudflare stops taking in data until 00:00 UTC. Persisted data counts; with `persist: false` the data is exported and not stored, so it should not count against this (the page says "persisted data contributes"). The cost is that the Cloudflare dashboard then shows no logs. The Workers Logs page also says: max retention 7 days, 5 billion logs a day for an account, then a 1% sample.

## Limits

| Item | Free-tier figure | Source |
|---|---|---|
| Grafana Cloud metrics | 10k active series a month | grafana.com/pricing |
| Grafana Cloud logs | 50 GB ingested a month | grafana.com/pricing |
| Grafana Cloud traces | 50 GB ingested a month | grafana.com/pricing |
| Grafana retention | 14 days (metrics, logs, traces) | grafana.com/pricing |
| Grafana users | 3 active a month | grafana.com/pricing |
| Card for Grafana free | "No credit card required" (metrics, logs, traces sections) | grafana.com/pricing |
| Grafana trace ingest rate | default 500,000 bytes a second a tenant; over it spans are dropped | Grafana usage limits |
| Grafana log ingest rate | default 5 MB a second a user | Grafana usage limits |
| Grafana free stack dashboards and folders | hard-limited at 1,000 each | Grafana usage limits |
| Workers export lag | "several minutes" | Cloudflare OTel page |
| Cloudflare Free ingestion | 0.5 GB a day, 7 days | Observability pricing |
| Workers trace retention in Cloudflare | 7 days | Traces page |
| Export format | JSON only | Cloudflare OTel page |
| Metrics export | not available | Cloudflare OTel page |

What Grafana does when a free monthly ingest cap is passed: **not confirmed** (its page says reaching limits "does not affect your invoice").

Our size: at most 100,000 Worker requests a day. Even at 2 KB of telemetry per request that is about 200 MB a day, about 6 GB a month, far under 50 GB. Head sampling keeps it lower still.

## Alternatives

| Option | Verdict |
|---|---|
| Workers Logs only (`observability.enabled`) | Already on. 7 days, searchable in the dashboard. The fallback. |
| Tail Worker to our own sink | Uses Worker requests and CPU. Skip. |
| Logpush | "Only available on the Workers Paid plan". Out. |
| Axiom, Honeycomb, Sentry OTLP | Listed destinations. Sentry is already the errors choice (ADR 0001); free sign-up card status is covered in `error-tracking-free.md`. |
| PostHog | Listed for **logs only**. Possible spill-over, but PostHog is analytics only (AGENTS.md). |
| SDK-based OTLP from inside the Worker | Costs subrequests and CPU. Never. |

## How it fits Safecrack

Logs already follow one JSON shape (`ts, level, msg, requestId, job, route, ms`), so Grafana can index them as they are. Traces help the slow paths: relay, faucet, indexer, queue consumer. Start with a low trace rate (5%) and a log rate that fits the numbers above. SLI sampler rows stay in D1, not in Grafana, because Grafana's 14-day retention is too short for a monthly error budget.

## Recommended decision

1. Keep `observability.enabled` (Workers Logs) as the baseline and the fallback.
2. Add the Grafana export **only after** Heris creates a Grafana free stack and the two destinations, and only after confirming the Free plan accepts them. Record the answer in the ADR.
3. Use `persist: false` for traces so Cloudflare's 0.5 GB a day cap is not spent twice. Keep `persist` true for logs so the dashboard still shows them, at a sampling rate under about 0.5.
4. No `OTLP_*` Worker secrets. The header lives in the destination.
5. If the destination is missing, or the Free plan refuses it, change nothing: Workers Logs only.

## Sources (all read 2026-12-06)

- Workers OpenTelemetry export (config keys, persist, beta wording): https://developers.cloudflare.com/workers/observability/opentelemetry-export/
- Exporting OpenTelemetry data (destinations, providers, JSON only): https://developers.cloudflare.com/workers/observability/exporting-opentelemetry-data/
- Export to Grafana Cloud: https://developers.cloudflare.com/workers/observability/exporting-opentelemetry-data/grafana-cloud/
- Workers traces (sampling, 7-day retention): https://developers.cloudflare.com/workers/observability/traces/
- Workers Logs (7 days, 5 billion a day, head sampling): https://developers.cloudflare.com/workers/observability/logs/workers-logs/
- Observability pricing (Free 0.5 GB a day): https://developers.cloudflare.com/observability/pricing/
- Workers pricing (Logpush Paid only): https://developers.cloudflare.com/workers/platform/pricing/
- Workers limits (10 ms, 50 subrequests): https://developers.cloudflare.com/workers/platform/limits/
- Destinations search result summary (API path, destination list): https://developers.cloudflare.com/workers/observability/exporting-opentelemetry-data/
- Grafana Cloud pricing and free tier: https://grafana.com/pricing/
- Grafana OTLP endpoint: https://grafana.com/docs/grafana-cloud/send-data/otlp/send-data-otlp/
- Grafana usage limits: https://grafana.com/docs/grafana-cloud/cost-management-and-billing/understand-your-invoice/usage-limits/
