# Error tracking for the Worker, for free

Written 2026-12-06 by workstream observability-reliability. Code to come: `workers/platform/src/observability/report.ts`. The app side already exists: `app/src/lib/errors.ts`.

## The problem

When a cron job, a queue consumer or a route throws, nobody sees it unless they read logs. We want to know within minutes, with a grouped issue list, at $0 and with no card. The Worker also has 10 ms CPU and 50 subrequests per invocation, so the reporter must be one small `fetch`, off the request path (`ctx.waitUntil`).

## How it works

**Sentry, without the SDK.** A Sentry DSN looks like `https://<publicKey>@<host>/<projectId>`. The SDK turns it into `POST https://<host>/api/<projectId>/envelope/`. An envelope is three JSON lines: an envelope header (`event_id`, `dsn`, `sent_at`), an item header (`{"type":"event"}`) and the event itself. Auth is the public key, sent as `X-Sentry-Auth` or in the query string (`?sentry_key=<key>&sentry_version=7`). `app/src/lib/errors.ts` already does exactly this from the browser, so the Worker can reuse its `parseDsn` and `envelope` shape with `platform: "javascript"`, `exception.values[]` and a `request.url` with the query string removed. Send the stack as text, not parsed frames, or the issue grouping is weak. A Worker `fetch` to Sentry is one subrequest.

**PostHog `$exception`.** One `POST https://us.i.posthog.com/i/v0/e/` (EU: `eu.i.posthog.com`) with `api_key` (project token), `event: "$exception"`, a `distinct_id` and `properties.$exception_list`: a list of `{ type, value, mechanism: {handled, synthetic}, stacktrace: {type: "raw", frames: [...]} }`. A frame needs `platform: "custom"`, `lang` and `function`. `$exception_fingerprint` is optional; leave it out and PostHog hashes the pattern, or set it ourselves to group by route and job. For a server event with no player, use a fixed `distinct_id` such as `worker` and add `$process_person_profile: false`. PostHog answers 200 even when it silently drops an event with no `distinct_id`, so a test must check the field, not the status.

**Workers Logs.** Already on: `observability.enabled: true` in `wrangler.jsonc`. Every invocation writes a log; `console.log` JSON is searchable in the dashboard. `head_sampling_rate` (0 to 1, default 1) keeps only a share of requests. No grouping, no alerting by itself.

## Limits

| Service | Figure | Status |
|---|---|---|
| Sentry Developer plan: errors | 5k errors | Sentry pricing page. "Per month" is **not confirmed**: the page gives no period (sources below call it monthly). |
| Sentry Developer: lookback | 30 days | Pricing page |
| Sentry Developer: users | 1 | Pricing page; a second teammate needs a paid plan |
| Sentry Developer: card at sign-up | **Not confirmed.** The pricing page says only that the Business trial needs no card. Third-party reviews say no card. Settle it at sign-up (see decision). | |
| Sentry: over quota | Events past quota "will not be accepted" (quota docs, paid plans; not confirmed for Developer) | |
| Sentry envelope | Event item at most 1 MiB; query-string auth documented | develop.sentry.dev |
| PostHog error tracking | First 100,000 exceptions a month free, no card | PostHog pricing pages |
| PostHog events retention (Free plan) | 1 year (pricing page, all events; error-tracking-specific figure **not confirmed**) | |
| PostHog protections | Server-side rate cap per project or issue; optional billing limit; capture body under 20 MB | Docs |
| Workers Logs retention | 7 days | Workers Logs docs |
| Workers Logs size | 256 KB per log; 5 billion logs per account per day, then a 1% sample | Workers Logs docs |
| Workers Logs allowance on Free | From 2026-12-01: ingestion 0.5 GB per day, then new data is dropped until 00:00 UTC; storage 7 days. No per-day event count is published | Cloudflare observability pricing |
| Workers Free | 10 ms CPU, 50 subrequests, 100,000 requests a day | Workers limits |

## Alternatives

| Option | Verdict |
|---|---|
| Sentry SDK in the Worker | Larger bundle, more CPU. The raw envelope does the same job. Not needed. |
| Better Stack error tracking | Its pricing page lists 100,000 exceptions free, but the Better Stack sign-up card question is not confirmed. Not researched further. |
| Logs only | Always works, nothing to set up, but no grouping and you must go and look. Last fallback. |
| Cloudflare Tail Workers | Not read for this note. Skipped. |

## How it fits Safecrack

- One helper `reportError(env, ctx, err, tags)`. Choose the sink once per isolate from secrets: `SENTRY_DSN`, else `POSTHOG_KEY` (the Worker already needs a PostHog key for server events), else `console.error` of one JSON line (`ts, level, msg, requestId, job, route, ms`).
- Cap: 20 reports per minute per isolate plus a fingerprint (`route|job|error name|first stack frame`) so one loop cannot burn the 5k Sentry events in a day. At the cap, count and log once.
- Redact before sending (`safety/redact.ts`): no request bodies, no wallet lists, no headers, no query strings. Add `requestId` and `release` as tags so a player's quoted id finds the event.
- Cost per report: one subrequest, near-zero CPU (build the string, `fetch`). Cron jobs that already use many subrequests must reserve one for the reporter.
- Flag `FEATURE_ERROR_REPORTING === "on"`, off by default. Plain logs stay on either way.
- Free-limit watch: Workers Logs ingestion is capped at 0.5 GB a day from 2026-12-01. One JSON line per request is fine, but do not log payloads. If we near the cap, set `head_sampling_rate` below 1.
- Keep the front end as is: PostHog autocapture plus optional `VITE_SENTRY_DSN`.

## Recommended decision

1. Worker errors go to **Sentry only if `SENTRY_DSN` is set and the Sentry sign-up needed no card**. The person creating the account checks the sign-up screens and records the answer in HUMAN-NEEDED. If a card is asked for, do not create the account.
2. Otherwise send **PostHog `$exception`** events (free, no card, 100k a month).
3. Otherwise **structured logs only** (Workers Logs, 7 days).
4. Never fail a request because reporting failed: `waitUntil`, catch everything, no retry.
5. Because Sentry's 5k errors a month is small, send only unhandled errors and failed jobs, not 4xx answers.

## Sources (read 2026-12-06)

- Sentry pricing: https://sentry.io/pricing/
- Sentry plans and quotas: https://docs.sentry.io/pricing/ and https://docs.sentry.io/product/accounts/quotas/
- Sentry envelope format: https://develop.sentry.dev/sdk/foundations/transport/envelopes/
- Sentry authentication: https://develop.sentry.dev/sdk/foundations/transport/authentication/
- Sentry sign-up page: https://sentry.io/signup/ (no card statement for Developer)
- Third-party, for context only, not official: https://fixter.dev/blog/sentry-pricing (via web search)
- PostHog pricing: https://posthog.com/pricing and https://posthog.com/docs/error-tracking/pricing
- PostHog manual `$exception` capture: https://posthog.com/docs/error-tracking/installation/manual.md
- PostHog capture API: https://posthog.com/docs/api/capture
- Workers Logs: https://developers.cloudflare.com/workers/observability/logs/workers-logs/
- Cloudflare observability pricing: https://developers.cloudflare.com/observability/pricing/
- Workers limits: https://developers.cloudflare.com/workers/platform/limits/
