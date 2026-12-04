# Helius webhooks

Workstream: indexer · Written 2026-12-04 · Used by `workers/platform/src/routes/chain.ts` (`POST /api/v1/internal/helius`)

## The problem

The indexer has to learn about new Safecrack transactions within seconds, so the vault page, tickets and live room update right away. A Worker can't keep a socket open to an RPC node, and polling every few seconds would burn Helius credits and D1 reads. A webhook flips it around: Helius calls us when a transaction touches our program.

## How it works

You register a webhook (in the Helius dashboard or with its API) with:

- `webhookURL`: where Helius POSTs. Ours: `https://<worker>/api/v1/internal/helius`.
- `webhookType`: `raw`, `enhanced` or `discord`, with `rawDevnet` / `enhancedDevnet` for devnet. **We use `rawDevnet`**. Enhanced parsing only knows common programs (swaps, NFT sales), not ours, and raw gives exactly the `getTransaction` shape our decoder already reads.
- `accountAddresses`: the addresses to watch. Ours: the program id. Every transaction that invokes it lists it as an account.
- `transactionTypes`: `["ANY"]` for raw webhooks.
- `authHeader`: any string. Helius sends it back verbatim in the `Authorization` header of every delivery. That's how we know the call is really from Helius.

A delivery is a POST with a **JSON array** of transactions, each shaped like a `getTransaction` result (`slot`, `blockTime`, `transaction`, `meta`). Helius can group several transactions in one delivery.

## Delivery guarantees and limits

- **At least once, best effort.** If our endpoint doesn't answer 2xx, Helius retries up to 3 times about a second apart, then drops the delivery. A dropped delivery is gone for good: there's no replay.
- **Duplicates happen.** A retry after a slow 200 delivers the same transaction twice.
- **No ordering promise.** Two deliveries can arrive in any order.
- **Auto-disable.** On the free plan, a webhook whose deliveries fail 95% or more over 24 hours is switched off. A broken deploy for a day would silently stop it.
- **Cost.** Each delivered event costs 1 credit. Creating, editing or listing webhooks through the API costs 100 credits a call (the dashboard is free to use). The free plan has 1M credits a month and allows a small number of webhooks.

## What Safecrack does about each limit

| Limit | Our answer |
|---|---|
| Fake callers | `Authorization` must equal the `HELIUS_WEBHOOK_SECRET` Worker secret, compared in constant time (SHA-256 both, `crypto.subtle.timingSafeEqual`). Otherwise 401, and nothing touches D1. |
| Duplicates | Every signature goes into `indexed_txs` once. A repeat is counted as `skipped` and changes nothing (tested). |
| Out of order | Writes are order-free upserts: each column is owned by one instruction, and counts are recomputed from rows (see `idempotent-event-processing.md`). |
| Lost deliveries | The cron forward poll (`getSignaturesForAddress until: head`) every minute catches anything missed, and skips what the webhook already stored without fetching it again. |
| Auto-disable | The endpoint answers 200 fast and does the publishing in `waitUntil`. Bad items in the array are ignored, not errors. `GET /api/v1/indexer/status` shows, per source (webhook, poll, backfill), how many transactions came in and the newest slot, so a quiet webhook is visible. |
| Big deliveries vs. 10 ms CPU | At most 1 MB (413 above that) and 10 new transactions applied per request. If a delivery holds more, the first 10 are applied and the answer is 503 with `remaining`; Helius retries, the applied ones are skipped, and the next 10 go in. If retries run out, the cron poll picks up the rest. Devnet deliveries are usually one transaction, so this rarely happens and can't push the failure rate toward auto-disable. |
| Failed transactions | Recorded as seen (`ok = 0`) and nothing else, exactly like the cron poll. |
| Credits | Devnet traffic is ~100–300 transactions a day, so webhooks use under 10k credits a month. |

## Alternatives

- **Poll only:** works (it's our fallback) but adds up to a minute of delay.
- **Enhanced webhooks:** don't decode custom Anchor programs.
- **Helius LaserStream / gRPC:** paid plans only.
- **Our own `logsSubscribe` in a Durable Object:** possible later, but a DO with an outbound WebSocket stays awake and uses DO duration. The webhook costs nothing while idle.

## Setup (one-time, needs Heris's Helius login)

See `docs/roadmap/HUMAN-NEEDED.md`, item H5. In the Helius dashboard: Webhooks → New → type *Raw*, network *Devnet*, transaction type *Any*, address `67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n`, URL as above, auth header = the value set with `wrangler secret put HELIUS_WEBHOOK_SECRET`.

## Sources (read 2026-12-04)

- Helius webhooks overview, types, `authHeader`, retries — https://www.helius.dev/docs/webhooks
- Webhook FAQ (retries, duplicates, auto-disable) — https://www.helius.dev/docs/faqs/webhooks
- Credits per call and per webhook event — https://www.helius.dev/docs/billing/credits
- Free plan limits — https://www.helius.dev/pricing
