# Public API design: keys, limits, paging, caching and what it costs on the free plan

Written 2026-12-06 by workstream public-api. Code: `workers/platform/src/public/`, `src/routes/public.ts`, `packages/shared/src/public-api.ts`. Decisions: [ADR 0021](../adr/0021-public-api-keys-metering-privacy.md).

## The problem

Other apps should be able to read Safecrack's vaults, results, crowd data, boards and settlement proofs. We need a way to know who is calling (so one bad caller can be cut off), a cap on how much each caller costs us, and a guarantee that nothing private leaves. All of it on Cloudflare's free plan: 10 ms CPU per request, 5M D1 reads and 100k D1 writes a day, 100k Durable Object requests a day.

## How the well-known APIs do keys

- **Stripe** keys are `sk_live_...` and `sk_test_...`: a type prefix, then random characters. The prefix tells a human (and a secret scanner) what it is and whether it touches real data. Test keys give a full sandbox. We copy this.
- **GitHub** moved to prefixed tokens (`ghp_`, `gho_`, ...) with a CRC32 checksum in the last 6 characters, base62-encoded. The prefix makes tokens easy to scan for, and the checksum lets a scanner (or a client) reject made-up tokens without calling a server. Its blog says the underscore is not a base64 character, so random strings rarely match the pattern. We copy the prefix and the checksum. Source: GitHub blog, "Behind GitHub's new authentication token formats" (read 2026-12-06).
- Both show a key once and keep only a way to recognise it. GitHub's post does not say how it stores them; the usual answer is a hash.

## Why a fast hash is right here

A password hash (bcrypt, argon2) is slow on purpose, because a person's password has few bits of guessable choice and the hash makes each guess expensive. An API key is 32 random bytes (256 bits). Nobody can guess one, so slowing the check protects nothing, and a slow hash would cost more than the 10 ms CPU a free Worker request has. SHA-256 of the whole key is stored in a UNIQUE column and looked up by equality. If the database leaked, the hashes cannot be turned back into keys. Looking up by hash also removes the timing-attack worry of comparing secrets: the attacker does not control the hash's bytes.

## Key rotation and revocation

- Rotation makes a new key and gives the old one an end time (`revoked_at` in the future, default 24 h, 0 to 72). While it runs, both work, so a deploy can switch without a gap. Keys in their grace period stop counting toward the cap of 3.
- Revoking sets `revoked_at = now`. Every isolate caches a key's record for 30 s (so a revoke reaches every isolate within 30 s; the isolate that served the revoke forgets at once). That is the price of not reading D1 on every call.
- Unknown hashes are cached 30 s too, so a flood of invented keys costs one D1 read per hash, and the checksum rejects most invented keys before any lookup.

## Paging, idempotency, versioning, errors

- **Paging:** Stripe uses `starting_after` plus `limit` 1 to 100 and `has_more`. We use one opaque `cursor` plus `limit` (max 100) and answer `{ data, next }`, where `next` is null on the last page. Cursors are keyset (a sort value plus an id), so a row inserted between pages never makes a page repeat or skip a row. The cursor says "after this key", not "skip N rows".
- **Idempotency:** the public API is all `GET`, which is idempotent by definition, so it needs no idempotency keys. Writes (webhook subscriptions, owned by sdk-webhooks) will take an `Idempotency-Key` header.
- **Versioning:** the URL carries the major version (`/api/v1/public`). Inside v1 we only add: new routes, new optional fields, new enum values the SDK treats as unknown. Removing or renaming anything is a v2. Responses are validated against the zod schemas in `packages/shared/src/public-api.ts`, shared with the SDK.
- **Errors:** the platform's shared shape `{ error: { code, message, details?, requestId? } }`. 401 for any bad key (one message for wrong, malformed, revoked, rotated-out and suspended, so the API cannot be used to learn which keys exist), 403 for a missing scope, 404 for private things, 429 for limits.
- **CORS:** `Access-Control-Allow-Origin: *` is safe because the public API never uses cookies: a browser only sends a key if the page's own code holds it. The preflight allows `Authorization`, `X-API-Key` and `If-None-Match`; the limit headers are exposed.

## Rate-limit headers

The IETF draft `draft-ietf-httpapi-ratelimit-headers` (revision 12, read 2026-12-06) is still a draft and no longer defines `RateLimit-Limit/Remaining/Reset`: it defines `RateLimit-Policy` and `RateLimit`, and says that when `Retry-After` and `RateLimit` both appear on a 429, `Retry-After` wins. Most real APIs still send the three older headers (GitHub sends the `X-RateLimit-*` forms). We send `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` (seconds until the window resets) on every response, plus `Retry-After` on every 429. That is what the brief asks for and what client libraries parse today; moving to the draft's headers later is additive.

## The free-limit arithmetic

Numbers are the free plan's, from Cloudflare's docs (D1 limits page read 2026-12-06: 50 queries per Worker invocation, a `db.batch()` counts as one; AGENTS.md has the daily numbers).

| Cost | Where | Per day, worst case | Share of the free limit |
|---|---|---|---|
| Key lookup (D1 read of one row via a UNIQUE index) | once per key per isolate per 30 s | a free key makes at most 5,000 calls a day, so at most 5,000 lookups; 200 keys cap it at 1M rows | up to 20% of 5M reads, in practice a few thousand |
| Per-minute limit | memory | 0 | 0 |
| Daily cap (Durable Object) | one DO request per block of 30 calls | 5,000 / 30 = 167 per free key; 200 keys: about 33k | about 33% of 100k DO requests, in practice far less |
| Usage rows (D1 write) | one batched upsert per isolate every 5 minutes, one row per key per route group | capped by a DO-counted budget of 20,000 rows a day | 20% of 100k writes |
| Sign-ups, key creates and rotations | per request | budget 2,000 a day, about 3 writes each | 6% of 100k writes |

So the API can never use more than 26% of the day's D1 writes, under the brief's 30% line, and no request writes to D1 itself. If the usage budget runs out, counts are dropped (and logged); limits keep working because they do not depend on D1.

The per-minute limit lives in the isolate, so a key whose calls land on several isolates may get a few more than 60 a minute. The daily cap is exact because the Durable Object hands out the blocks. The first is a speed bump, the second is the cost guard.

## Caching

Open vaults: `Cache-Control: public, max-age=0, s-maxage=5, stale-while-revalidate=5`. Settled rounds never change: `public, max-age=3600, s-maxage=86400, immutable`. Every body gets an ETag (SHA-256 of the JSON), and `If-None-Match` answers 304. On `*.workers.dev` Cloudflare's CDN does not cache Worker responses, so these headers mainly help browsers and a future custom domain. A shared cache that serves a stored copy skips our metering; that is acceptable because those calls cost us nothing.

## What stays private

See ADR 0021, decision 3. In short: one function (`serialize.ts`) turns database rows into responses, every person goes through `getProfileCards(env, wallets, undefined)` (the anonymous viewer), the card Map keys are never put in a response, private profiles answer 404, and a test seeds a hidden-wallet player and fails if their address shows up anywhere.

## Alternatives

- **OAuth 2 client credentials:** more moving parts, needs a token endpoint and expiry handling. API keys are what the roadmap and the SDK need, and rotation covers the safety.
- **HMAC-signed keys (no lookup):** a key carrying its own signature could be checked without D1, but then revoke has to be a deny-list read anyway. A lookup with a 30 s cache is simpler.
- **Workers Rate Limiting binding:** windows are only 10 or 60 s and counts are per location (see ADR 0002). Fine for the minute limit but it cannot hold a daily cap.
- **Analytics Engine for metering:** not on the free plan's list we allow ourselves; D1 counters are small enough.

## Sources (read 2026-12-06)

- Stripe API reference, pagination: https://docs.stripe.com/api/pagination
- GitHub blog, new authentication token formats: https://blog.github.com/engineering/platform-security/behind-githubs-new-authentication-token-formats/
- IETF `draft-ietf-httpapi-ratelimit-headers-12`: https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/
- Cloudflare D1 limits: https://developers.cloudflare.com/d1/platform/limits/

## Vault routes (second PR)

- **Reads.** The list is one query on `round_crowd` joined to `rounds`, using the insights `whereOf`
  filter and the same `(lock_ts, round)` keyset cursor as the app history. A keyset cursor says "after
  this row", not "skip N rows", so a vault inserted while you page cannot shift the next page. The
  detail routes call `findRound` and `roundDetail` with no wallet, so the per-player `mine` list is
  never even read. Cost: 1 D1 query for a list, 2 round trips for a detail (one batch of 4 reads, one
  for the vault mode), all well under the 50-query limit.
- **Upcoming.** A vault that has not opened has no account, so `status=upcoming` is computed: for each
  pool with a round in the last 2 days, the next slot is `last lock + k * round_secs` (k = 1, or more
  when the crank has fallen behind). One grouped query, nothing stored.
- **Status names.** The chain says open, settled, void. The API says `active` for open, because the
  brief and the app both say "active vault".
- **Sandbox.** `sk_test_` keys never reach D1 for data: they read `packages/shared/src/public-fixtures.ts`.
  Fixture addresses are hashes of a label, so they are valid base58 addresses (the same id check
  runs for both key kinds) but belong to nobody.
- **Cache.** Open vaults and the live list: `s-maxage=5`. Settled and void vaults never change:
  `immutable`, one day at the edge. Everything has an ETag, so a poller pays one tiny 304.

## Settlement proof and datasets (third PR)

- **Proof, not trust.** A caller should not have to believe `/result`. `/rounds/:roundId/verify` returns
  the inputs of a settlement (the pool's five calls, two Pyth prices per feed with publish time, tickets
  per pick pattern) next to the program's outputs, and `recompute()` in `packages/shared` runs the same
  leg math the program was ported from. Cost: 1 D1 query to find the round plus one batch of 3 reads.
  `verified` is only true when result, winners, paid score and share all match.
- **What is not stored.** The program checks Pyth's confidence interval on chain (`max_conf_bps`) but the
  round account keeps only price, exponent and publish time. So `confidenceBps` is null; a caller who wants
  it reads the price update account from the signature in `prices[].signature`.
- **Datasets.** CSV and JSON lines, 30 days and 2,000 rows a request, key required. A page is read 500
  rows at a time by keyset, joined in memory (under 1 MB, the response cap) so the next cursor can ride in
  a header. Worst case about 4 round trips for the rows (plus 4 for `prices`), far under 50 queries. CPU is
  the encode loop: 2,000 rows is a few ms, which is why the cap is 2,000 and not the app's 5,000.
- **Caching keyed calls.** Anything answered for a key is `Cache-Control: private` with `Vary:
  Authorization, X-API-Key`; otherwise an edge cache could hand a keyed answer to a caller whose key was
  never checked or metered. Anonymous answers can still be shared.
