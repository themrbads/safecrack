# Brief: indexer (Wave 1)

Read `AGENTS.md` first. Tracker rows: workstream `indexer` (Parts 8.4, 17.2, 17.3, 17.6, Project 04).

## Goal
A complete, rebuildable read model of everything the Safecrack program has ever done, in D1, so profiles, stats, leaderboards, history, insights, the public API and webhooks all read from one trusted place.

## You own
`workers/platform/src/indexer/`, `workers/platform/src/routes/chain.ts` (plus one mount line), your D1 migrations (`wt claim d1`), research notes and ADRs on indexing.

## Key facts (read the code to confirm)
- Program `67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n` (devnet). Accounts: Pool, Round, Ticket (`packages/shared/src/domain.ts`, `idl/safecrack.json`).
- **The crank claims and closes Ticket accounts right after settlement.** Historical tickets therefore no longer exist as accounts; you must rebuild them from transaction history: the `enter` instruction data and accounts, and the `claim` payouts. Rounds and pools stay as accounts.
- `chain-v2` is adding `emit!` events. Decode them when present, but the parser must work from instruction data alone too, for old transactions.

## Build
1. **Tables:**
   - `pools`, `rounds` (lock/end, prices, result mask, pot, winners, share, state, pick_counts snapshot)
   - `tickets` (round, owner, picks, poster, entry signature, slot, block time, payout, claim signature, outcome: won / lost / refunded)
   - `price_snapshots`, `chain_events` (deterministic id `signature:ixIndex:type`, raw JSON)
   - `indexer_cursor`
   Index for "tickets by owner by time" and "tickets by round".
2. **Backfill:** walk `getSignaturesForAddress(program)` back to the deploy, fetch transactions in batches (respect 10 RPS on Helius free; resumable via the cursor), parse with the IDL coder, upsert idempotently.
3. **Live:**
   - Primary: a Helius webhook (enhanced or raw) → `POST /api/v1/internal/helius` with a shared-secret header. Look up whether devnet webhooks are free and record it.
   - Fallback: the cron trigger polls new signatures each minute.
   - Each new event becomes a shared-envelope event and goes to a Queue (free 10k ops/day; batch) for downstream consumers. Also notify the `VaultRoom` DO (realtime workstream) through a small documented interface (`env.VAULT_ROOM` stub fetch `/event`).
4. **Reconcile:** a job that compares D1 against live accounts (open rounds, pool carry) and logs drift.
5. **Routes:**
   - `GET /api/v1/vaults?state&limit&cursor`, `GET /api/v1/vaults/:roundId`
   - `GET /api/v1/players/:wallet/tickets?cursor`, `GET /api/v1/players/:wallet/summary` (counts only; stats math is Wave 2)
   - Cursor pagination with a documented shape.
6. **Rebuild command:** `scripts/reindex.mjs` drops and rebuilds the read model from chain. Rebuild must equal live (test with fixtures).

## Done when
- Backfill of the live devnet history completes on staging (or locally against devnet if staging isn't up yet) and the counts match the chain (rounds played, tickets, total paid).
- Tests: the parser against recorded real transactions (save fixture JSON in `workers/platform/test/fixtures/`), duplicate delivery is a no-op, out-of-order delivery is handled, a webhook with a bad secret is rejected.
- Research notes: Solana tx/log structure + RPC history methods; Helius webhooks; idempotent event processing. ADR on the indexing strategy (webhook + poll + reconcile). CURRICULUM rows for 13.4 (RPC, tx) and 13.2 (event-driven, idempotency, queues) filled.
