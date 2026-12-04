# Turnstile, and rate limits that hold across Cloudflare

Written 2026-12-04 by workstream platform-core. Code: `workers/platform/src/lib/turnstile.ts`, `src/lib/rate-limit.ts`, `src/lib/game/faucet.ts`. Decision: `docs/adr/0002-platform-core.md`.

## The problem

The faucet hands out play-USDC and the relayer pays transaction fees in real devnet SOL from the platform hot key. A script could drain both. We need bot checks and exact per-IP and per-wallet limits, for free.

## Turnstile

Cloudflare's free CAPTCHA replacement. The page renders a widget (usually invisible). It runs browser challenges and gives the page a token. The server sends the token plus a secret key to `siteverify` and gets back `success`.

- Free, unlimited, no card. A widget is made in the Cloudflare dashboard (sitekey public, secret into `wrangler secret put TURNSTILE_SECRET`).
- **Tokens are single-use and expire after 300 s.** A second `siteverify` for the same token fails, so a replayed token is useless. We don't retry, so we don't send `idempotency_key`.
- The answer includes the `hostname` the widget ran on and the `action` the page set. We require both to match (our host, `faucet`), so a token solved on another site or for another action is refused.
- Test keys exist that always pass or always fail, for e2e tests.
- **Our rollout:** locally and in previews the check is skipped when `TURNSTILE_SECRET` is missing, because the current app doesn't render the widget yet. With `ENVIRONMENT=production` and no secret, the faucet refuses with 503 (fail closed). If `siteverify` is unreachable we also return 503 rather than skipping the check.

## Rate limiting: three options

| Option | How it counts | Problem for us |
|---|---|---|
| **Workers Rate Limiting binding** | `limit({ key })` against a fixed rule | Window must be **10 or 60 seconds**. Counts are **per Cloudflare location** and eventually consistent. Our faucet needs "1 per wallet per 10 minutes" and "20 per IP per hour", which it can't express. |
| Cache API counter | Read and write a cached number | Per data center, not atomic, and its behaviour on `workers.dev` isn't documented. |
| **Durable Object per key** (chosen) | One SQLite-backed object per key, e.g. `faucet:wallet:<address>` | One extra request per check (free plan: 100k DO requests a day). |

A Durable Object is single-threaded and exists in exactly one place, so its count is exact worldwide. `RateLimiter.hit(limit, windowSecs)` keeps `{start, count}` in the object's built-in key-value storage, and sets an **alarm** at the end of the window that deletes everything, so idle keys don't keep storage. Over the limit, it throws a 429 in the shared error shape with a `retry-after` header.

## Limits in use

| Where | Limit | Counted after |
|---|---|---|
| `/auth/nonce` | none (stateless HMAC, no storage) | |
| `/auth/verify` | 10 per minute per IP, 5,000 a day in total | exact message, nonce HMAC, signature |
| `/game/state?owner=` | 60 per minute per IP, per isolate (in memory) | |
| `/game/prepare` | 30 per minute per IP | |
| `/game/faucet` | 1 per wallet per 10 min, then 20 per IP per hour, 200 a day in total | Turnstile |
| `/game/relay` | 6 per minute per ticket owner, 20 per IP, 1,000 a day in total | transaction checks, every player signature |
| `/game/feedback` | 10 per hour per IP, 500 a day in total | |

Order matters. A quota is only counted once the request has proved what it can cheaply prove, so a forged request can't spend a real player's quota. The faucet checks the wallet cooldown first, then the IP, then the balance (≥ 25 play-USDC gets "You still have play-USDC"), and gives the wallet's slot back if anything fails before the transfer is sent.

**Daily budgets** are one more DO per name (`budget:relay`, `budget:faucet`, ...) with a 24 h window. They cap what a botnet with many IPs can cost in a day. **SOL floor:** relay and faucet also refuse when the hot key has under 0.05 SOL (balance read at most once a minute per isolate), so the key is never drained to zero.

`/state?owner=` is polled by every open app, so a DO request there would burn the 100k free DO requests a day. It uses a per-isolate counter instead: not exact worldwide, but it bounds the RPC calls one client can cause in one place.

At about 3 to 4 DO requests per faucet or relay call, devnet traffic stays far under 100k a day.

## The relayer's own checks

Rate limits stop volume. They don't stop a crafted transaction. `checkRelayTx` (unchanged rules from `ops/server.mjs`) plus new ones in this PR:

- Compute budget: only `SetComputeUnitLimit` ≤ 400k and `SetComputeUnitPrice` ≤ 200k µlamports. The old server allowed any compute-budget instruction, so a player could set a huge priority fee that the relayer would pay.
- Lighthouse assertion instructions (wallets add them) are allowed, at most 4, only if they don't touch the relayer's account, and only assertion kinds (first byte 2 to 17 in Lighthouse's instruction enum). `MemoryWrite` (0) and `MemoryClose` (1) write accounts, so they're refused.
- The `enter` data must be exactly 41 bytes (8 discriminator, 1 picks, 32 poster).

## Sources (read 2026-12-04)

- Turnstile server-side validation: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
- Turnstile test keys: https://developers.cloudflare.com/turnstile/troubleshooting/testing/
- Rate Limiting binding: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
- Durable Objects SQLite storage and alarms: https://developers.cloudflare.com/durable-objects/api/storage-api/, https://developers.cloudflare.com/durable-objects/api/alarms/
- Durable Objects pricing (free plan): https://developers.cloudflare.com/durable-objects/platform/pricing/
- Cache API: https://developers.cloudflare.com/workers/runtime-apis/cache/
