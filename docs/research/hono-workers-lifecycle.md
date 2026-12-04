# Hono on Cloudflare Workers: how a request flows

Written 2026-12-04 by workstream platform-core. Code: `workers/platform/src/`.

## The problem

The old game API (`ops/server.mjs`) was one Node process on Railway with hand-rolled `if (url === ...)` routing. The platform needs versioned routes (`/api/v1`), validated input, one error shape, request ids, logs, OpenAPI, and the same origin for the app's static files. All of that has to run on the Workers free plan: **10 ms of CPU per request**, 100k requests a day, 128 MB memory per isolate.

## How a Worker runs a request

- Cloudflare runs our code in a V8 **isolate**, not a container. An isolate starts in about 5 ms and is reused for many requests, so **module-level variables survive between requests in the same isolate**, but you can't count on it (isolates are evicted, and different locations have different isolates). We use this for the `/state` cache and the cached hot-key signer. Neither is needed for correctness.
- The entry point is `export default { fetch(request, env, ctx) }`. `env` holds the bindings (D1, Durable Objects, assets, secrets, vars). `ctx.waitUntil(promise)` lets work finish after the response is sent. We use it for the `last_seen` update.
- **CPU time and wall time are different.** Waiting on `fetch`, D1 or a Durable Object doesn't count toward the 10 ms. Only JavaScript work does. So an RPC-heavy endpoint like `/state` is fine, but parsing a huge body or a slow crypto library is not. Ed25519 through WebCrypto (`crypto.subtle.verify`) runs natively and costs microseconds.
- **Static assets:** with `assets.directory` set, Cloudflare serves files without running the Worker at all (free and unlimited). `run_worker_first: ["/api/*", "/play/*"]` sends only those paths to our code. `/play/*` goes there because the play app is a single-page app inside a sub-folder, and the default fallback would serve the landing page.

## Hono

Hono is a small router built on the web-standard `Request` and `Response` (about 14 kB, no Node APIs). In order:

1. `app.use("*", requestLog)`: assigns a request id (from the `cf-ray` header, else a UUID), times the request, and writes one JSON log line. The id goes back in the `x-request-id` header and inside every error body.
2. `bodyLimit` on `/api/*` (16 KB): stops oversized bodies before they're parsed, which protects the CPU budget.
3. The route's own middleware (`cors` only on `/api/v1/game/*`, `requireSession` on `/me`, rate limits and Turnstile inside handlers).
4. Validators (`jsonBody(schema)`, `queryParams(schema)`) parse with **zod 4** and throw `ApiException("bad_request")` with the zod issues.
5. `app.onError(handleError)` turns every thrown error into `{ error: { code, message, details?, requestId } }`. Unknown errors become `internal` without leaking the message.

**OpenAPI.** Rather than add `@hono/zod-openapi` (another dependency, and it wraps every route), each route registers a small doc with `describeRoute`. `z.toJSONSchema()` (built into zod 4) turns the same zod schemas into OpenAPI 3.1 schemas, so the spec can't drift from the validators. Served at `/api/v1/openapi.json`.

## Things we found the hard way

- **`@solana/kit` needs `globalThis.isSecureContext`.** Its browser build checks it before any crypto call, and workerd doesn't define it. Without a one-line polyfill (`src/lib/solana/secure-context.ts`, imported first), every signature check throws "Cryptographic operations are only allowed in secure browser contexts". This would have broken production too, not just tests.
- **Public devnet RPC returns 403 to Workers.** workerd adds a `CF-Worker` header to outbound requests, and `api.devnet.solana.com` blocks it. So `RPC_URL` (Helius) is a required secret, and the code fails with a clear 503 when it's missing instead of silently using public devnet. For `wrangler dev`, `scripts/devnet-rpc-proxy.mjs` forwards localhost to public devnet from Node, which isn't blocked.
- **Tests** run inside workerd with `@cloudflare/vitest-plugin` (the newer name of the vitest pool). D1 migrations are applied in `test/setup.ts` from `readD1Migrations`. Outbound RPC is stubbed by spying on `globalThis.fetch`.

## CPU budget, measured

`packages/shared/src/state-cpu.bench.ts` (Node V8, close to workerd):

| Work | CPU |
|---|---|
| One round PDA (SHA-256 per bump plus the curve check) | ~1 ms |
| Decode the pool plus 11 rounds | ~1.5 ms |
| Decode one ticket | ~0.08 ms |
| A cold `/state` (PDAs not cached yet) | ~13 ms |

So a cold `/state` is a little over the 10 ms limit. Cloudflare lets an isolate go over now and then, and PDAs, ATAs and the blockhash are memoized per isolate, so the next calls skip most of it. A warm refresh grows with open tickets and crosses 10 ms at about 110 to 150. That is the point where the indexer's D1 read model has to take over `/state`. A hand-written curve check and base58 were tried and were not faster than `@solana/kit`, so they were dropped.

## Alternatives

- **itty-router**: smaller, but no middleware story, so we'd rebuild what Hono gives us.
- **Plain fetch handler** (what `ops/server.mjs` did): fine for 5 routes, not for 50.
- **Express on Node**: doesn't run in Workers.

## Sources (read 2026-12-04)

- Hono on Cloudflare Workers: https://hono.dev/docs/getting-started/cloudflare-workers
- Hono middleware and validation: https://hono.dev/docs/guides/middleware, https://hono.dev/docs/guides/validation
- Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- How Workers works (isolates): https://developers.cloudflare.com/workers/reference/how-workers-works/
- Static assets routing and `run_worker_first`: https://developers.cloudflare.com/workers/static-assets/routing/
- Vitest integration: https://developers.cloudflare.com/workers/testing/vitest-integration/
- zod JSON Schema: https://zod.dev/json-schema
