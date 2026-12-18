# Developer portal patterns: what a first-time developer needs in five minutes

Written by `embed-portal`, 2026-12-06. Decision: [ADR 0029](../adr/0029-embed-widget-frame-policy-portal-scope.md).

## The problem
A developer who lands on `/developers` wants a working call in five minutes: a key, one command to paste, a result on screen, and an answer when something fails. Anything that gets between them and the first successful call loses them.

## What the good portals do (Stripe, Helius, Neon, Cloudflare)
Patterns summarised from what I know of their public docs and dashboards. I did not re-fetch those pages today, so treat this list as design input, not as quotes (no code or text copied):
1. **A three-step quick start on the front page**: make a key, run one request, see the answer. The request is a copy button, with the key already filled in after the key is made.
2. **A test mode that cannot hurt anyone.** Stripe has `sk_test_`; we have `sk_test_` too (public-api): the same routes, fixed sample answers, a lower limit, no database read.
3. **Keys shown once.** A dashboard lists a prefix, a name, "last used" and revoke; the full key appears only in the creation response, with a clear "copy it now" step. Rotation gives a grace period so deploys do not break.
4. **Usage and limits on one screen**: calls per day, errors, throttled calls, per key, and the exact headers a client will see (`RateLimit-*`, `Retry-After`).
5. **Docs rendered from the same schema as the server.** Reference pages drift when hand-written. We render OpenAPI.
6. **Guides by task**, each ending with something that runs: "read a vault", "check a settlement", "get a webhook".
7. **A troubleshooting table by symptom**, not by system: 401, 403, 429, bad signature, blank widget, CORS. Each row has the cause and the fix in a line.
8. **Webhook tooling**: endpoint list, event picker, a "send test" button, a delivery log and replay. Most integration time goes here.

## What we build (and what we leave out)
Routes under `/play/developers` (the app's router; see ADR): landing and quick start, keys, docs, SDK, guides, webhooks, usage, limits, sandbox, embed builder, examples, help. Left out on purpose: team accounts, billing, OAuth apps, an API explorer for live keys (a live key is only used from code, never pasted into a web page that is not its owner's, to keep keys off the page).

Sign-in is the existing wallet session; registration calls `POST /api/v1/developer/register` (human check included). No new auth.

## Rendering OpenAPI without a heavy library
Swagger UI and Redoc are 1 MB or more. The spec is under 200 KB and every route has a summary, a query/body schema and an example, so a small renderer is enough:
- Fetch `/api/v1/public/openapi.json` once; keep it for the session; the Worker serves it with an ETag.
- Group paths by tag; one expandable card per operation: method chip, path, summary, parameters table, request body, response example, a `curl` line with a copy button.
- JSON Schema is shown as a flat table (`name`, `type`, `required`, `description`), following `$ref` one level; deeper schemas show as a collapsed JSON block.
- "Try it" works only with a `sk_test_` key and only for GET (all public routes are GET).
The renderer is plain React over the shared UI components: about 300 lines.

## Free-limit view
- The portal's own reads: one usage query per page view (`api_usage_daily`, indexed by developer), cached 60 s per developer in the isolate; key lists are one query.
- Docs are static after the first load; the OpenAPI document is fetched once.
- The Worker serves the portal's app shell like any app route.

## Sources
- Stripe docs: API keys, test mode, webhooks (stripe.com/docs). Helius docs (helius.dev/docs), Neon docs (neon.com/docs). Recalled, not re-fetched on 2026-12-06; nothing copied.
- OpenAPI 3.1 specification (spec.openapis.org).
