# 0003. Indexing strategy: webhook + poll + reconcile

- Status: accepted (2026-12-04)
- Decides: roadmap 8.4 (indexer), 17.2/17.3 (events, idempotency), 17.6 (indexing); TRACKER rows F8.4.*, F17.2.*, F17.3.*, F17.6.*
- Deciders: indexer workstream

## Context

D1 holds a read model of the Safecrack program that anyone can rebuild from chain (AGENTS.md, Part 17.1). Ticket accounts close at claim, so history only exists in transactions. Constraints: $0 (Helius free, Workers Free), 10 ms CPU and 50 subrequests per invocation, D1 100k writes a day, Queues 10k operations a day. Public devnet returns 403 to Workers. Helius webhooks retry 3 times and then drop the delivery, and may duplicate it. See `docs/research/solana-transactions-and-rpc-history.md`, `helius-webhooks.md`, `idempotent-event-processing.md`.

## Decision

1. **Three ways in, one apply path.** Every source decodes raw transactions with the IDL and calls `applyTransactions`:
   - **Helius `rawDevnet` webhook** (primary, seconds of delay) at `POST /api/v1/internal/helius`, checked against `HELIUS_WEBHOOK_SECRET`.
   - **Cron forward poll** every minute (fallback for missed deliveries): `getSignaturesForAddress(program, until: head)`, oldest first, at most 20 transactions per run, skipping signatures already stored.
   - **Backfill**: the same cron step walks back with `before` until the deploy, one page per run; or `scripts/reindex.mjs` rebuilds from Node in a few minutes (needed because public devnet blocks Workers).
2. **Idempotent and order-free writes**: signature dedupe, upserts keyed by address, column ownership, and derived fields (counts, stakes, outcome, carry) recomputed from rows, never incremented. One `db.batch` per delivery.
3. **Events**: deterministic ids `signature:ixIndex:type` (`chainEventId`), and `<round>:lock:VaultLocked` for the time-based lock. Stored in `chain_events` with `ON CONFLICT DO NOTHING RETURNING`; only new ones go to the `safecrack-events` queue and to the pool's VaultRoom DO. Backfill doesn't publish. When context is missing, the event is skipped rather than guessed: **events are never wrong, at worst missing.**
4. **Commitment `confirmed`**, with **reconcile** every 10 minutes as the safety net: compare open or recently changed rounds and all pools with their live accounts (`getMultipleAccounts`), repair chain-owned fields, record drift in `indexer_cursor('reconcile')`, and log it.
5. **Decode instructions first, events second.** Instruction data and accounts are always present; event logs can be truncated. Events add payout amounts and price values, and token-balance deltas or the account (via reconcile) fill in when they're missing.

## Consequences

- Duplicate and out-of-order delivery are no-ops by construction (tests in `workers/platform/test/indexer-apply.test.ts`).
- Worst case for a lost webhook is one minute of delay. Worst case for a bug in apply is caught by reconcile within 10 minutes, and fixed for good by `reindex.mjs`.
- Cost: about 1,440 polls a day plus one credit per transaction, ~50k Helius credits a month; D1 writes scale with transactions (tens per transaction), far under 100k a day on devnet.
- A new program version only needs a new IDL file. A new instruction needs a small handler in `apply.ts`.
- Queue consumers must still dedupe on `event.id` (Queues are at least once).

## Rejected

- **Poll only:** simpler, but up to a minute late for live screens.
- **`getProgramAccounts` snapshots:** cannot see closed tickets.
- **Durable Object holding a `logsSubscribe` socket:** stays awake, costs DO duration, and logs alone miss accounts.
- **`finalized` commitment:** ~13 s more delay for a rollback risk reconcile already covers.
- **Third-party indexers (Helius DAS, The Graph-style hosts):** don't decode our program, or cost money.
