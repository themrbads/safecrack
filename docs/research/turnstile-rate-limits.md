# Turnstile, and rate limits that hold across Cloudflare

Written 2026-12-04 by workstream platform-core. Code: `workers/platform/src/lib/turnstile.ts`, `src/lib/rate-limit.ts`, `src/lib/game/faucet.ts`. Decision: `docs/adr/0002-platform-core.md`.

## The problem

The faucet hands out play-USDC and the relayer pays transaction fees in real devnet SOL from the platform hot key. A script could drain both. We need bot checks and exact per-IP and per-wallet limits, for free.

## Turnstile

Cloudflare's free CAPTCHA replacement. The page renders a widget (usually invisible). It runs browser challenges and gives the page a token. The server sends the token plus a secret key to `siteverify` and gets back `success`.

- Free, unlimited, no card. A widget is made in the Cloudflare dashboard (sitekey public, secret into `wrangler secret put TURNSTILE_SECRET`).
- **Tokens are single-use and expire after 300 s.** A second `siteverify` for the same token fails, so a replayed token is useless. We send `idempotency_key` so our own retry of a network error doesn't count as reuse.
- Test keys exist that always pass or always fail, for e2e tests.
- **Our rollout:** the check runs only when `TURNSTILE_SECRET` is set. The current app doesn't render the widget yet, and turning it on early would break the faucet. If `siteverify` is unreachable we return 503 (fail closed) rather than skipping the check.

## Rate limiting: three options

| Option | How it counts | Problem for us |
|---|---|---|
| **Workers Rate Limiting binding** | `limit({ key })` against a fixed rule | Window must be **10 or 60 seconds**. Counts are **per Cloudflare location** and eventually consistent. Our faucet needs "1 per wallet per 10 minutes" and "20 per IP per hour", which it can't express. |
| Cache API counter | Read and write a cached number | Per data center, not atomic, and its behaviour on `workers.dev` isn't documented. |
| **Durable Object per key** (chosen) | One SQLite-backed object per key, e.g. `faucet:wallet:<address>` | One extra request per check (free plan: 100k DO requests a day). |

A Durable Object is single-threaded and exists in exactly one place, so its count is exact worldwide. `RateLimiter.hit(limit, windowSecs)` keeps `{start, count}` in the object's built-in key-value storage, and sets an **alarm** at the end of the window that deletes everything, so idle keys don't keep storage. Over the limit, it throws a 429 in the shared error shape with a `retry-after` header.

## Limits in use

| Where | Limit |
|---|---|
| `/auth/nonce` | 30 per minute per IP |
| `/game/faucet` | 1 per wallet per 10 min, 20 per IP per hour, and none at all if the wallet already holds ≥ 25 play-USDC |
| `/game/relay` | 6 per minute per ticket owner |
| `/game/feedback` | 10 per hour per wallet |

The balance check runs **before** the limiters, so a wallet that's simply full doesn't use up its quota.

At about 2 DO requests per faucet call and 1 per relay, 100k a day is far more than devnet traffic needs. If that ever gets close, the first thing to drop is the nonce limiter (sign-in is already protected by single-use nonces).

## The relayer's own checks

Rate limits stop volume. They don't stop a crafted transaction. `checkRelayTx` (unchanged rules from `ops/server.mjs`) plus new ones in this PR:

- Compute budget: only `SetComputeUnitLimit` ≤ 400k and `SetComputeUnitPrice` ≤ 200k µlamports. The old server allowed any compute-budget instruction, so a player could set a huge priority fee that the relayer would pay.
- Lighthouse assertion instructions (wallets add them) are allowed, at most 4, and only if they don't touch the relayer's account.

## Sources (read 2026-12-04)

- Turnstile server-side validation: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
- Turnstile test keys: https://developers.cloudflare.com/turnstile/troubleshooting/testing/
- Rate Limiting binding: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
- Durable Objects SQLite storage and alarms: https://developers.cloudflare.com/durable-objects/api/storage-api/, https://developers.cloudflare.com/durable-objects/api/alarms/
- Durable Objects pricing (free plan): https://developers.cloudflare.com/durable-objects/platform/pricing/
- Cache API: https://developers.cloudflare.com/workers/runtime-apis/cache/
