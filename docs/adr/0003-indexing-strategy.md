# 0003. Indexing strategy: webhook + poll + reconcile

- Status: accepted (2026-12-04), revised the same day after review of PR #13
- Decides: roadmap 8.4 (indexer), 17.2/17.3 (events, idempotency), 17.6 (indexing); TRACKER rows F8.4.*, F17.2.*, F17.3.*, F17.6.*
- Deciders: indexer workstream

## Context

D1 holds a read model of the Safecrack program that anyone can rebuild from chain (AGENTS.md, Part 17.1). Ticket accounts close at claim, so history only exists in transactions. Constraints: $0 (Helius free, Workers Free), 10 ms CPU and 50 subrequests per invocation, D1 100k writes a day, Queues 10k operations a day. Public devnet returns 403 to Workers. Helius webhooks retry 3 times and then drop the delivery, and may duplicate it. See `docs/research/solana-transactions-and-rpc-history.md`, `helius-webhooks.md`, `idempotent-event-processing.md`.

## Decision

1. **Three ways in, one apply path.** Every source decodes raw transactions with the IDL and calls `applyTransactions`:
   - **Helius `rawDevnet` webhook** (primary, seconds of delay) at `POST /api/v1/internal/helius`, checked against `HELIUS_WEBHOOK_SECRET`. At most 10 new transactions per request and 1 MB; a bigger delivery gets the first 10 applied and a 503, so Helius's retry applies the next 10 (the applied ones are skipped).
   - **Cron forward poll** every minute (fallback for missed deliveries): `getSignaturesForAddress(program, until: head)`, oldest first, at most 10 transactions per run, skipping signatures already stored. Failed transactions are recorded (`ok = 0`) without being fetched, the same as the webhook does.
   - **Backfill**: the same cron step walks back with `before` until the deploy, one page per run; or `scripts/reindex.mjs` rebuilds from Node in a few minutes (needed because public devnet blocks Workers).
   - The cursor moves only past what was applied, so a run that dies half-way resumes where it stopped. A signature the RPC can't return holds the poll for at most 3 tries and 5 minutes; then it's recorded in `indexer_missing`, logged as `indexer.tx_skipped`, and skipped. The reconcile tick retries skipped ones at `finalized`.
2. **Idempotent and order-free writes**: signature dedupe, upserts keyed by address, column ownership, and derived fields recomputed from rows, never incremented. Every derived `UPDATE` matches only rows whose value actually changes (`IS NOT`), because D1 bills each matched row as a write. Ticket outcomes are recomputed only for rounds that settled or voided and tickets that were entered or claimed in the batch. A round's stakes are not stored; reads compute `tickets × pool.stake`. Statements go in `db.batch` chunks of 50.
3. **Events**: deterministic ids `signature:ixIndex:type` (`chainEventId`), and `<round>:lock:VaultLocked` for the time-based lock. When one top-level instruction calls Safecrack more than once through CPI, each call gets its own events, and the second call onward is `signature:ixIndex.call:type`. Stored in `chain_events` with `ON CONFLICT DO NOTHING RETURNING`; only new ones go to the `safecrack-events` queue and to the pool's VaultRoom DO. Backfill doesn't publish. When context is missing, the event is skipped rather than guessed: **events are never wrong, at worst missing.**
4. **Commitment: `confirmed` for live, `finalized` for the rest.** The webhook and the forward poll read `confirmed` (about 1 s behind). Backfill, reconcile, skipped-signature retries and `reindex.mjs` read `finalized`, so the repair path never copies a block that can still be rolled back. **Reconcile** runs on its own cron tick (minute 5, 15, 25…, not with a sync step) and compares open or recently changed rounds and all pools with their accounts (`getMultipleAccounts`). It repairs chain-owned fields, but never moves a round backwards: an account read showing an earlier state than D1 is reported as `stale_account` and nothing is written (`WHERE state <= ?` guards the write). It also fills `closed_slot` from the read's context slot when the settle transaction was never seen. Drift goes to `indexer_cursor('reconcile')` and the log.
5. **Decode instructions first, events second.** Instruction data and accounts are always present; event logs can be truncated. Events add payout amounts and price values, and token-balance deltas or the account (via reconcile) fill in when they're missing. A truncated log (`Log truncated`) marks the round `needs_refresh = 1`, creating a placeholder row if the round isn't known yet, so the next reconcile reads its account.

## Consequences

- Duplicate and out-of-order delivery are no-ops by construction (tests in `workers/platform/test/indexer-apply.test.ts` and `indexer-robustness.test.ts`).
- Worst case for a lost webhook is one minute of delay. Worst case for a bug in apply is caught by reconcile within 10 minutes, and fixed for good by `reindex.mjs`.
- Reorg risk: a `confirmed` block that gets rolled back (very rare) can leave a row the chain doesn't have until reconcile or a rebuild corrects it. Payouts never depend on D1, so the cost is a wrong number on screen for up to 10 minutes.
- Cost: about 1,440 polls a day plus one credit per transaction, ~50k Helius credits a month. D1 writes, measured for a 100-ticket round (`meta.rows_written`, index writes included): about 11 rows per entry, 8 per claim and 114 for the settle, so roughly 2,000 rows for a full 100-ticket vault, and the 100th entry costs the same as the first. Even 40 such vaults a day stay under 100k.
- CPU, measured in Node 22 (same V8 as Workers) on the recorded devnet transactions with D1 stubbed out: a cold isolate spends ~6 ms on its first transaction and ~0.3 ms on each after it, so 10 per request is ~9.5 ms cold and ~1.6 ms warm. 20 was ~12.5 ms cold, which is why the caps are 10. Real numbers from the deployed Worker are a deploy step (Workers dashboard → CPU time).
- A new program version only needs a new IDL file. A new instruction needs a small handler in `apply.ts`.
- Queue consumers must still dedupe on `event.id` (Queues are at least once).

## Rejected

- **Poll only:** simpler, but up to a minute late for live screens.
- **`getProgramAccounts` snapshots:** cannot see closed tickets.
- **Durable Object holding a `logsSubscribe` socket:** stays awake, costs DO duration, and logs alone miss accounts.
- **`finalized` everywhere:** ~13 s more delay on live screens for a rollback risk that reconcile (which does read `finalized`) already covers.
- **Third-party indexers (Helius DAS, The Graph-style hosts):** don't decode our program, or cost money.
