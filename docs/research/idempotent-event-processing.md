# Idempotent, order-free event processing

Workstream: indexer · Written 2026-12-04 · Used by `workers/platform/src/indexer/apply.ts`, `publish.ts`, `sync.ts`

## The problem

The same Solana transaction can reach the indexer up to four ways: the Helius webhook, a webhook retry, the cron poll and a full rebuild. They arrive in any order. Queue consumers downstream (realtime rooms, notifications, stats) get messages at least once too. If any step counted "+1 ticket" each time it saw a transaction, the numbers would drift and nobody could tell. Roadmap Part 17.2/17.3 asks for deterministic event ids and consumers that are safe to run twice.

## The ideas, plainly

**Idempotent** means doing it twice gives the same result as doing it once. **Order-free** (commutative) means doing A then B gives the same result as B then A. If every write has both properties, duplicates and reordering stop mattering.

### 1. A natural key for everything

- Transactions: the signature. `indexed_txs` remembers each one; a repeat is skipped before any work.
- Rows: the on-chain address (pool, round, ticket PDA). Upserts use `INSERT … ON CONFLICT(address) DO UPDATE`.
- Events: `signature:ixIndex:type` (from `chainEventId` in `packages/shared`). Time-based events with no transaction use `<round>:lock:VaultLocked`.

### 2. Column ownership

Each column is written by exactly one instruction. `enter` owns `owner`, `picks`, `entry_slot`. `claim` owns `claim_sig`, `payout_*`. So `claim` arriving before `enter` creates a ticket row with only the claim columns, and `enter` later fills the rest. Neither overwrites the other. Where two sources could write the same field (the ticket owner is known to both), `COALESCE(existing, new)` keeps the first.

### 3. Recompute, don't increment

Counts and outcomes (`rounds.tickets`, `pick_counts`, `tickets.outcome`, `pools.carry`) are never `+1`. After every batch, `deriveRounds` / `derivePools` recompute them from the rows with one SQL statement per round. Running it again gives the same answer. Running it after a reordered delivery gives the same answer. This is the event-sourcing idea in small: the transactions are the log, the tables are a view you can rebuild at any time (`scripts/reindex.mjs` does exactly that and checks the result against the chain).

### 3b. Recompute cheaply: D1 bills matched rows

D1 counts every row an `UPDATE` matches as a write, even if the new value equals the old one. A naive "recompute every outcome in the round" after each ticket would rewrite 1 + 2 + … + 100 = 5,050 rows for a 100-ticket vault. So:

- Every derived `UPDATE` has `WHERE … AND (column IS NOT new_value)`, so an unchanged row isn't matched and costs nothing. Running derive twice writes zero rows the second time (tested).
- Ticket outcomes are recomputed only where they can change: all tickets of a round that settled or voided in this batch, and the single ticket entered or claimed.
- A round's total stakes aren't stored at all: they're always `tickets × pool.stake`, so the API computes them when reading.
- Measured for a 100-ticket round (index writes included): ~11 rows per entry, 114 for the settle, 8 per claim. The 100th entry costs the same as the first (test: `indexer-robustness.test.ts`).

### 4. Publish only what's new

Events go into `chain_events` with `INSERT … ON CONFLICT(id) DO NOTHING RETURNING id`. Only the ids that come back are sent to the queue. A duplicate delivery inserts nothing, so nothing is published twice from our side.

### 5. "Never wrong, at worst missing"

When context is missing (a `VaultOpened` whose pool hasn't been seen yet), the indexer skips the event rather than guess. A guessed field could differ from the one emitted on a later replay, and consumers would see two versions of the "same" event. Reconcile and the next delivery fill the gap.

### 6. One transaction per batch

All row writes for a batch, including each transaction's `indexed_txs` row, go into one `db.batch([...])`, which D1 runs as a single SQL transaction. A crash there leaves nothing half-written, and the retry starts clean. The derived fields (counts, outcomes, carry) are recomputed in a second step right after, because they need the rows the first step wrote. If the Worker dies between the two, the next transaction for that round recomputes them: every round sees a settle or void and then one claim per ticket after its entries. A rebuild (`reindex.mjs`) always fixes it too.

### 7. A cursor that only moves past finished work

The cron step remembers its place in `indexer_cursor` (`head` for the forward poll, `backfill_before` going back). If the RPC drops in the middle of a run, the step still writes the cursor up to the last transaction it applied and then fails. The next run carries on from there (tested: a run that dies after 3 transactions, then resumes, ends up with exactly the same tables as a clean run). One signature the RPC can't return would block that forever, so after 3 tries and 5 minutes it's skipped and recorded in `indexer_missing` for a later retry.

## Queues: at least once

Cloudflare Queues deliver each message **at least once**. A consumer that throws, or calls `msg.retry()`, gets the message again, up to `max_retries` (ours: 3). After that the message goes to a dead-letter queue if one is configured, or is dropped. So every consumer of `safecrack-events` must dedupe on `event.id` (the VaultRoom does; a D1 consumer would use `INSERT … ON CONFLICT DO NOTHING`).

Free plan numbers (2026-12-04): Queues are on Workers Free with **10,000 operations a day**. Writing, reading and deleting a message are an operation each, per 64 KB, so one message costs about 3. Messages are kept **24 hours** on Free (not configurable). We batch up to 100 events per message, so a busy devnet day (~300 transactions, ~400 events) is about a dozen operations.

Our consumer validates each event with the shared zod schema, drops invalid ones (logged, never retried, since retrying can't fix them), runs consumers, and acks. If a consumer throws, the message is retried.

## Race conditions we thought about

- **Webhook and poll at the same moment:** both may fetch the same transaction. The signature check and upserts make the second write a no-op, and `RETURNING` publishes the event once.
- **Two cron runs overlapping:** the cursor moves only past applied work; a step that loses the race re-applies work that's already there, harmlessly.
- **Reconcile reading an old account:** an RPC node a few slots behind can return a Round account from before its settle. Reconcile never moves state backwards (`WHERE state <= ?`), reports it as `stale_account`, and leaves the row alone (tested).
- **Chain moving during a rebuild:** `reindex.mjs` catches up until no newer signatures remain before verifying.

## Alternatives

- **Exactly-once delivery** (Kafka transactions, outbox + 2PC): much more machinery, not available on free Cloudflare, and still needs idempotent consumers in practice.
- **Locking / a single writer Durable Object:** serialises writes but adds a hop and DO requests (100k a day free). Not needed once writes commute.
- **Increment counters with a processed-set check:** works only if the check and increment are atomic and no event is ever replayed out of order; recompute is simpler and self-healing.

## Sources (read 2026-12-04)

- Cloudflare Queues delivery guarantees, retries, dead-letter queues — https://developers.cloudflare.com/queues/reference/delivery-guarantees/ and https://developers.cloudflare.com/queues/configuration/batching-retries/
- Cloudflare Queues pricing (Free plan, 10k ops/day, 64 KB per op, 24 h retention) — https://developers.cloudflare.com/queues/platform/pricing/
- D1 batch statements run as one transaction — https://developers.cloudflare.com/d1/worker-api/d1-database/#batch
- SQLite `UPSERT` and `RETURNING` — https://sqlite.org/lang_upsert.html, https://sqlite.org/lang_returning.html
- Roadmap Part 17.2/17.3 (`docs/vision/master-roadmap.md`) and `packages/shared/src/events.ts`
