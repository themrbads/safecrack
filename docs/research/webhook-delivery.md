# Webhook delivery on the free plan

Written 2026-12-06 by `sdk-webhooks`. Read with ADR 0028 and `docs/research/idempotent-event-processing.md`.

## The problem

A developer wants Safecrack to call their server when something happens (a vault settles, a ticket
is confirmed) so they do not poll. Three things must hold: the call really came from us, nobody
can replay an old one, and one slow or hostile server cannot hurt anyone else. On top of that the
whole thing has to fit a $0 Cloudflare account.

## How the two best-known senders do it

| | Stripe | GitHub |
|---|---|---|
| Header | `Stripe-Signature: t=<unix>,v1=<hex>[,v1=<hex>]` | `X-Hub-Signature-256: sha256=<hex>` |
| What is signed | `"<t>.<raw body>"` | the raw body |
| Replay defence | `t` is inside the signed text; libraries reject more than 5 minutes of drift (tolerance 0 turns the check off) | none (a captured request can be replayed forever) |
| Secret rotation | old secret stays valid up to 7 days; one `v1` per active secret, receiver accepts any match | one secret |
| Retries | up to 3 days, exponential back-off, live mode; 3 tries over a few hours in sandbox | manual redelivery only |
| Redirects | a 3xx counts as a failure | n/a |
| Ordering | **not guaranteed**; track event ids, do not use `created` | not guaranteed |
| Duplicates | possible; log processed event ids | possible; `X-GitHub-Delivery` id |
| Extra fields | unknown entries in the header must be ignored (`secret`, `destination`, `payload` are unsigned debug data) | |

Sources (read 2026-12-06): https://docs.stripe.com/webhooks (signature, replay, retries, ordering, rotation),
https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries (HMAC, `sha256=` prefix,
constant-time compare, test vector `757107ea…3e17`).

**What we copy:** Stripe's timestamped HMAC (replay window), several `v1` entries during rotation,
"3xx is a failure", "ignore unknown header parts", event id for dedupe. **What we skip:** the 3 day retry
tail (the queue cannot hold a delayed message longer than 24 h and the free plan keeps messages 24 h) and
Stripe's `v0` sandbox signature.

## Signing, in this order

1. Per-endpoint secret `HMAC-SHA256(WEBHOOK_MASTER_SECRET, "<endpointId>:<secretVersion>")`, shown as
   `whsec_<base64url>`. Nothing secret is stored in D1, so a database leak cannot forge a delivery.
   Rotation = `secret_version + 1`; the previous version stays valid 24 h, so we send two `v1` entries.
2. Signed text `"<t>.<raw body>"`, HMAC-SHA256, lowercase hex. The receiver compares in constant time
   against every `v1`, then checks `|now - t| <= 300 s`.
3. Verifying uses only WebCrypto (`crypto.subtle`), which exists in Node 20+, browsers, Deno, Bun and
   Workers. `crypto.subtle.verify` compares MACs in constant time, so we use it instead of hand-rolling
   a compare.
4. Each attempt is signed afresh (new `t`), the body and `Safecrack-Event-Id` stay identical.

## SSRF (we fetch a URL a stranger typed)

Rules checked at create time and again immediately before every send (the stored row could be edited
or the rules could change): `https` only, port 443 (or none), host is a DNS name, no IP literal in any
spelling (dotted, decimal `2130706433`, hex `0x7f000001`, short `127.1`, IPv6 in brackets, IPv4-mapped),
not `localhost` or a name ending `.localhost`, `.local`, `.internal`, `.lan`, `.home.arpa`, `.workers.dev`
(a Worker calling a Worker on the same zone is an error 1042 loop anyway), no `user:pass@`, no fragment,
no trailing-dot trick (`localhost.`), length caps. `redirect: "manual"`: any 3xx fails the attempt, so a
public URL cannot bounce us to an internal one.

Honest limit: a public hostname can still have a DNS record that points at a private address (rebinding).
Cloudflare does not document a private-range block on Worker `fetch()` (a search for one found only
third-party issues, 2026-12-06), so we cannot rely on the platform. A DNS-over-HTTPS lookup before every
send would cost one more subrequest and one more round trip each time and still leaves a gap between check
and connect. We therefore treat the Worker as holding **no secret reachable over the network** (the
Workers runtime has no VPC and our D1/KV/DO are bindings, not URLs), so the worst a rebinding hit can do
is make us POST a signed public-data JSON body to a private address and read a status code. The response
body is never stored or shown, only the status code and a 120-character error class. This is recorded in
ADR 0028 as the accepted residual risk.

## Retries on Queues

- `message.retry({ delaySeconds })` re-delivers one message later; the maximum delay is 24 h.
  (https://developers.cloudflare.com/queues/configuration/batching-retries/)
- Our schedule after the first try: **10 s, 1 min, 10 min, 1 h, 6 h** (5 retries, 6 attempts, about 7 h 11 min in total).
  `max_retries` must be at least 5 for the consumer, we set 6.
- After the last attempt we mark the delivery `dead` ourselves and also let the platform send the message
  to the dead-letter queue `safecrack-webhooks-dlq` (`dead_letter_queue` on the consumer; the platform
  creates it if missing; messages there are deleted after 4 days without a consumer).
- Because the delay lives in the queue, a retry costs no D1 write until it runs.
- Delivery is **at least once** and unordered. A queue message can be delivered twice (consumer crash
  after the POST). Each attempt carries `Safecrack-Event-Id` (stable) and `Safecrack-Delivery-Attempt`
  (counts up). The receiver dedupes on the event id, and the SDK documents that.

## Free limits (the number that goes in the ADR)

From https://developers.cloudflare.com/queues/platform/pricing/ and `/platform/limits/` (read 2026-12-06):

- **10,000 operations a day** on Workers Free. An operation is each 64 KB written, read or deleted,
  counted **per message**. A message that works costs **3** (write, read, delete). Each retry costs one more
  read. A message that goes to a DLQ costs one more write.
- Messages up to 128 KB; our delivery message is about 200 bytes (`{ d: deliveryId, a: attempt }`), so 1 op each way.
- 24 h retention, max 100 retries, max batch 100, delay up to 24 h, 250 concurrent consumers.
- The `EVENTS` queue already uses a few hundred ops a day (the indexer batches 100 events per message).

Budget math:

| Case | Ops |
|---|---|
| delivered first time | 3 |
| fails once then works | 3 + 1 (retry read) = 4 |
| fails all 6 attempts | 1 write + 6 reads + 1 delete + 1 DLQ write = 9 |
| per day, shared by every developer | **6,000 ops for webhooks**, leaving 4,000 for `EVENTS` and anything else |

So the cap is **6,000 webhook queue operations a day**, which is at most 2,000 first deliveries if every one
works, or about 660 deliveries that fail all the way. We count operations, not messages: a successful message
spends 3 when queued, every retry spends 1 more when scheduled. The caps are taken BEFORE any D1 insert (a delivery row is about 4 row writes of D1's 100k a day), so
when a developer's 500 a day or the shared allowance is spent, new deliveries are skipped and logged
(`webhooks.fanout_over_budget`), not written. A retry that cannot be paid is `dead: budget`.
The developer sees it in the delivery log. Per developer: 500 first deliveries a day.

D1 cost per delivery: one insert at fan-out, one update per attempt. About 3 writes on a clean delivery,
8 on a dead one. At the cap (2,000 deliveries) that is at most 6,000 to 16,000 of the 100,000 daily writes
(6 to 16 percent). Prune keeps 100 rows per endpoint, deletes in chunks of 200.

Durable Object cost: one `RateLimiter` request per fan-out batch for the global budget and one per developer,
and at most 10 developers (300 rows) per consumer invocation. The rest go in one `{ fan }` message on the
webhooks queue (3 operations from the same allowance) that a later invocation serves.

## Fan-out cost when nobody listens

`fanOutEvent` reads the list of active endpoints through a 30 s isolate cache (one D1 read per 30 s per
isolate, only while the feature is on). When the list is empty it returns at once: no queue write, no DO call,
no D1 write. `PrizePoolUpdated` is coalesced to one per pool per 30 s per isolate before anything else.

## Idempotency

`webhook_deliveries` has a unique `(endpoint_id, event_id)`. Fan-out uses `INSERT ... ON CONFLICT DO NOTHING`
and queues only rows that were new, so the `EVENTS` consumer retrying (or the indexer replaying) cannot send
two. A queue message delivered twice makes two HTTP calls with the same event id and attempt number; the
delivery row is updated by attempt number so the log stays right.

## Privacy

Payloads are public data only (`packages/shared/src/webhooks.ts`). Every wallet is looked up with
`getProfileCards` as an anonymous viewer. A hidden wallet becomes `{ hidden: true, displayName: "Hidden player" }`
with no wallet, no handle and no ticket address (a ticket PDA lets anyone test a guess against a wallet).
A private profile still sends `WinnerIdentified` (a win is on-chain and public) but sends no
`AchievementUnlocked`, because achievements are profile content.

## Sources

- https://docs.stripe.com/webhooks (2026-12-06)
- https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries (2026-12-06)
- https://developers.cloudflare.com/queues/platform/limits/ (2026-12-06)
- https://developers.cloudflare.com/queues/platform/pricing/ (2026-12-06)
- https://developers.cloudflare.com/queues/configuration/batching-retries/ (2026-12-06)
- https://developers.cloudflare.com/queues/configuration/dead-letter-queues/ (2026-12-06)
