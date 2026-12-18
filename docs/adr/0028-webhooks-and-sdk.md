# 0028. Webhooks and the SDK: signing and secret derivation, delivery cap and retries, SDK surface

- Status: accepted (2026-12-07)
- Decides: roadmap Part 9.2 and 9.3 (tracker rows F9.2.01 to 08, F9.3.01 to 11, P14.03, P14.07)
- Deciders: sdk-webhooks workstream, under ADR 0001 (free tiers only), ADR 0002 (chain owns money) and ADR 0021 (public API keys and privacy)
- Research: [webhook-delivery.md](../research/webhook-delivery.md), [sdk-packaging.md](../research/sdk-packaging.md)

## Context

Developers want to react to vaults without polling, and to trust that a request really came from us. We run on Workers Free: Queues allow 10,000 operations a day (a message that works costs 3, each retry 1 more), D1 allows 100,000 writes a day, a Worker request gets 10 ms of CPU. We fetch a URL a stranger typed, so the sender is also an SSRF risk. Players can hide their wallet, and no delivery may undo that.

## Decision

### 1. Signing and secret derivation
- Header `Safecrack-Signature: t=<unix seconds>,v1=<hex>[,v1=<hex>]`, where `v1 = HMAC-SHA256(secret, "<t>.<raw body>")`. Same shape as Stripe's, so existing receiver code and habits carry over. Other headers: `Safecrack-Event-Id`, `Safecrack-Event-Type`, `Safecrack-Delivery-Attempt`.
- The receiver checks the HMAC with a constant-time compare (`crypto.subtle.verify`) and rejects a timestamp more than 300 s from its own clock. Replays inside the window are handled by the event id (every consumer must be idempotent anyway).
- **Nothing secret is stored.** Each endpoint's secret is `whsec_` plus base64url of `HMAC-SHA256(WEBHOOK_MASTER_SECRET, "<endpointId>:<secret_version>")`. It is shown once on create and on rotate. Rotating bumps `secret_version` and keeps the previous version valid for 24 h: during that time the header carries two `v1` entries, so receivers can switch whenever they like.
- Why derive instead of store: a database leak (D1 export, a bad log line, a dump pasted in a ticket) gives an attacker nothing to forge with, and there is no secrets table to encrypt. The cost is that the master secret cannot be rotated without every developer re-copying their secret; that is acceptable and would be announced. `WEBHOOK_MASTER_SECRET` is a Worker secret (`wrangler secret put`), never in the repo.
- Receivers verify with the SDK's `verifyWebhook`, or with any HMAC library: the scheme is documented.

### 2. Delivery cap, retry schedule, and what is never sent
- **Cap: 6,000 queue operations a day for webhooks** (of the 10,000 free), which is at most 2,000 first deliveries a day if every one works, or about 660 that fail every attempt. We count operations, not messages. The rest is left for the `EVENTS` queue and anything else. A developer may cause at most 500 first deliveries a day. Over either cap a delivery is written `dead` with reason `budget` (no queue write) and the developer sees it in the log.
- Caps come before writes: the per-developer and shared allowances are taken before any delivery row is inserted, so an over-cap developer costs no D1 write (skipped and logged, not stored as `dead`). One consumer invocation serves at most 10 developers and 300 rows; the rest travel in one `{ fan }` queue message.
- Only subscribed event types are queued (nobody subscribed means zero queue operations), `PrizePoolUpdated` is coalesced to one per pool per 30 s, and retries are charged to the same budget.
- A delivery is one `fetch` with a 5 s abort, no redirects, 2xx is success. Attempts: now, then after 10 s, 1 min, 10 min, 1 h, 6 h (6 attempts). The delay comes from `message.retry({ delaySeconds })`. After the last attempt the message goes to `safecrack-webhooks-dlq` and the delivery becomes `dead`. `410 Gone` disables the endpoint at once. 20 consecutive failed deliveries, or 3 days of failure, disable it (the cron job). A dead delivery can be replayed (20 a day per developer). The last 100 deliveries per endpoint are kept.
- Delivery is **at least once and unordered**. Order by `occurredAt`, dedupe on `Safecrack-Event-Id` (chain events: `signature:ixIndex:type`).
- The URL is checked when it is saved and again before every send: `https` only, port 443, no IP literal, no `localhost`, private, internal or `.workers.dev` host, no credentials. Redirects are never followed.
- Payloads are public data only. A player who hid their wallet is `Hidden player` with no wallet, handle or ticket address; a private profile sends no `AchievementUnlocked`.
- Flag: `FEATURE_WEBHOOKS=off` (strict `=== "on"`). Off means 404 on `/developer/webhooks/*` and `/public/events`, and the fan-out line returns at once.

### 3. SDK surface and packaging
- `@safecrack/sdk`: ESM and CJS, no runtime dependencies, WebCrypto and `fetch` only, Node 18+, browser-safe (the docs say keys belong on a server). Methods: `vaults.list/all/get/result/crowd`, `profiles.get/stats`, `leaderboards.get`, `tournaments.list/all/get`, `rounds.proof/verify`, `datasets.stream`, `events.list/poll`, `health`, `verifyWebhook`, `signWebhook`, `PredictionCard`.
- `rounds.verify` re-computes the result mask, winners and share locally with the same math as the program (ported; a test runs the shared TypeScript port and the SDK port on the same inputs). Nothing the API computed is trusted except the raw prices and ticket counts.
- `events.poll` is a cursor poll with ETag and jittered backoff. A read-only socket from `VaultRoom` is not offered: every connected developer would hold a Durable Object connection against the 100,000 request and duration allowance, and there is no per-key limit on a socket. Polling an ETag-cached route costs one cheap request. Revisit if Cloudflare changes the free limits.
- Errors are typed (`ApiError`, `AuthError`, `NotFoundError`, `RateLimitError`, `NetworkError`, `WebhookSignatureError`). Retries: 429 and 5xx, full jitter, `Retry-After` obeyed up to 30 s.
- Response types are hand-written in the SDK and checked against the zod schemas in `packages/shared` by a test (the SDK cannot import a private workspace package at runtime). Public types contain no `any`.
- Packaging: the tarball (`npm pack`, under 30 KB) is built in CI and attached to a GitHub release; install with `npm i https://github.com/<org>/<repo>/releases/download/sdk-vX.Y.Z/safecrack-sdk-X.Y.Z.tgz` until `npm publish --access public` (needs Heris's login, HUMAN-NEEDED) is done. Semantic versioning: 0.x while the API is in beta; a breaking SDK change bumps the minor, then the major after 1.0.

## Consequences

- At most about 2,000 webhook deliveries a day across all developers on the free plan. This is the scarce number; it is shown in the portal and enforced in code. When the project moves to a paid plan the cap is one constant (`WEBHOOK_LIMITS.queueOpsPerDay`).
- A developer who loses their secret rotates it (they cannot read it back).
- Tournament events are mapped and tested with fixtures but nothing emits them until `tournaments` ships ("wired when owners ship").
