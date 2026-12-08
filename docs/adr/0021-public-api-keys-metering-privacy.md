# 0021. Public API: key format and hashing, metering and tiers, privacy through serializers

- Status: accepted (2026-12-06)
- Decides: roadmap Part 9.1 and 14 (tracker rows F9.1.*, P14.01, 02, 04, 05, 06, 09), the foundation that `sdk-webhooks`, `embed-portal` and `partners` build on
- Deciders: public-api workstream, under ADR 0001 (free tiers only) and ADR 0002 (D1 read model, chain owns money)
- Research: [public-api-design.md](../research/public-api-design.md)

## Context

Outside developers need to read Safecrack data. The platform runs on Workers Free (10 ms CPU, D1 5M reads and 100k writes a day, Durable Objects 100k requests a day), and the app lets players hide their wallet and make profiles private. The public API must never cost more than a fixed share of those limits and must never reveal what a player chose to hide.

## Decision

### 1. Key format and hashing
- A key is `sk_live_` or `sk_test_`, then 43 base64url characters (32 random bytes from `crypto.getRandomValues`), then 6 base62 characters of the CRC32 of those 43. 57 characters in all. The checksum lets clients, scanners and our own auth reject typos and made-up keys with no lookup.
- Only the SHA-256 (hex) of the whole key is stored, in a UNIQUE column, plus an 8-character display prefix (`sk_live_` and the first 8 random characters) and a key id (`key_` plus 16 hex) that is safe to show and log. **A fast hash is correct** because the key has 256 bits of entropy; a slow password hash only helps against guessable secrets and would burn the 10 ms CPU budget.
- The key is shown once, in the response that creates it (`Cache-Control: no-store`), and never read from the database again. Keys are never logged, never accepted in a query string (a request with `api_key=` is refused with 400 and the value is not echoed), and travel in `Authorization: Bearer` or `X-API-Key`.
- Wrong, malformed, revoked, rotated-out and suspended keys all answer the same 401. Repeated wrong keys are throttled per IP (30 a minute, then 429).
- At most 3 active live keys and 3 active test keys per developer, and 200 live keys in all (a free-limit guard). Registering needs a signed-in wallet session and Turnstile (action `developer_register`).
- Revocation: the database row changes at once; each isolate caches a key's record (and unknown hashes) for 30 s, so a revoke reaches every isolate within 30 s. Rotation gives the old key an end time (default 24 h) so deploys switch without a gap.
- `sk_test_` keys use the same routes and the same auth, but answer from deterministic fixtures in `packages/shared` and read nothing else from D1 (the key lookup itself is the one D1 read). They have their own smaller limit and no Durable Object use.

### 2. Metering and tiers
- Tiers in code (`TIER_LIMITS` in `packages/shared/src/public-api.ts`): `sandbox` 30 a minute and 1,000 a day; `free` 60 a minute and 5,000 a day; `partner` 600 a minute and 100,000 a day (an admin sets it; the `partners` workstream calls that route); anonymous callers (a small read-only subset) 20 a minute per IP, no daily counter.
- The minute limit is counted in the isolate (free, instant, slightly loose across isolates). The day cap is exact: the `RateLimiter` Durable Object reserves blocks of 30 calls (`take`), so a key costs one DO request per 30 calls.
- Usage counts (calls, errors, throttled) sit in memory and are *added* to `api_usage_daily` by one `db.batch` per isolate at most every 5 minutes (`calls = calls + excluded.calls`, so two isolates never overwrite each other). A DO-counted budget of 20,000 usage rows a day applies; past it, counts are dropped and logged, never the limits. Sign-ups, key creations and rotations share a budget of 2,000 a day. Worst case that is 26% of the day's D1 writes, under the brief's 30% line. `last_used_at` is rounded to the hour so it changes at most once an hour.
- Responses carry `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, and a 429 adds `Retry-After`.
- One cron line (`apiUsageJob`): a flush on `tick % 5` (no D1 call when the cron isolate has nothing) and one DELETE of rows older than 90 days on `tick % 60`.

### 3. Privacy through serializers
- `src/public/serialize.ts` is the only way a database row becomes a response. Handlers do not build JSON by hand.
- Every person goes through `getProfileCards(env, wallets, undefined)`: the anonymous viewer, never the caller's own session. A hidden wallet appears in no field, query echo or error. The card Map's keys are never serialised.
- A private profile answers 404, not 403 (the same as no profile). Boards leave out `hideFromBoards` players. Ticket data is aggregate only (counts, pot, crowd split).
- The settlement-proof route recomputes winners from the tickets with `packages/shared` leg math and returns counts and the winning pick pattern, never a wallet that is hidden.
- A privacy test seeds a hidden-wallet player and a private profile, calls every public route, and fails if the hidden wallet's address appears in any body, header or error.

### 4. Flag
`FEATURE_PUBLIC_API` is `off` in `wrangler.jsonc`; only the value `on` serves `/api/v1/public/*` and `/api/v1/developer/*`, everything else (including a typo) answers 404. PostHog flag `public_api` gates any app screen that links to it (the portal belongs to `embed-portal`).

## Consequences

- A developer who loses a key makes another; nothing can show the old one again.
- Per-minute limits are approximate when a key's calls land on many isolates; the day cap and the global budgets are exact.
- A revoke takes up to 30 s to reach every isolate. Recorded here and in the portal copy.
- If the usage write budget runs out, usage numbers undercount for the rest of that day. Limits are unaffected.
- Adding a route means: a scope (or reuse one), a serializer, a `describePublic()` with an example, and a privacy-test entry.

## Update: review fixes and the last routes (PR #50 follow-up, PR #52)

- **Rotation cannot dodge the caps.** A key in its rotation grace period still works, so it counts toward the 3-per-developer and 200-live caps (`revoked_at IS NULL OR revoked_at > now`). Only the key being replaced is left out, so a developer at the cap can still rotate; the most they ever hold is the cap plus the one in grace. A rotation hands the old key's tier to the new key, so a partner stays a partner.
- **One daily cap per developer and tier.** The day counter in the `RateLimiter` Durable Object is named `apikey:day:<developer>:<tier>:<day>`, not after the key, so extra keys never buy more calls. The minute limit stays per key (it is per isolate and approximate anyway). Callers without a key are limited per IP; an IPv6 address counts as its /64.
- **Cron.** `apiUsageJob` runs when `minute % 5 === 0` and calls `budget.d1.require(flush + prune)` before spending anything: at most 2 D1 calls a tick. A flush that fails after taking its write budget keeps that credit, so the retry does not spend the daily budget twice. The sign-up budget is spent only after the key caps pass.
- **Caching.** An answer to a call that carried a key is `private` (a shared cache must not serve it for a key it never checked) and every answer varies on `Authorization` and `X-API-Key`. Anonymous answers keep `s-maxage`.
- **Settlement proof.** `GET /rounds/:roundId/verify` returns the five calls, the Pyth prices of each feed, the tickets per pick pattern (counts only) and what the program wrote, and runs `recompute()` from `packages/shared/src/public-verify.ts` (the `packages/shared` leg math) on those facts. Pyth confidence is checked on chain and not stored by the indexer, so `confidenceBps` is null. Whether the safety valve was open is pool state at settle time; the route infers it from what the program paid (below a full house means the valve was open), so only the winners, score and share are checked in that case. Pick patterns come from `rounds.pick_counts`, the indexer's aggregate of the tickets table; reading every ticket would cost thousands of D1 rows a call.
- **Datasets.** `GET /datasets` and `/datasets/:name.csv|jsonl` reuse `insights/exports.ts` (`streamExport`, now with a `jsonl` format) but need a key, take at most 30 days and 2,000 rows a request and return the next cursor in `x-next-cursor`. They skip the `export_cache` write path: no per-request D1 write, and a page is a handful of read queries.
