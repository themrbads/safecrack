# Idempotent ledgers: XP that can be replayed

Workstream: progression · Written 2026-12-04 · Used by `workers/platform/src/progression/evaluate.ts`, `routes/progression.ts`, `migrations/0006_progression.sql`, [ADR 0009](../adr/0009-streaks-and-xp-rules.md)

Builds on [idempotent-event-processing.md](idempotent-event-processing.md) (the indexer's version of the same idea).

## The problem

XP comes from many places (tickets, streak steps, badges, challenge claims) and is computed by a cron that can run twice, crash halfway, or see a round late. A plain counter (`xp = xp + 10`) drifts the first time any of that happens, and nobody can tell. We need a total that is always the sum of rows anyone can recompute.

## How an idempotent ledger works

A **ledger** is an append-only list of entries: who, why, how much. The balance is the sum. Two properties make it safe:

1. **Deterministic ids.** Each entry's id is built from what caused it, not from a counter or a timestamp: `wallet:ticket:<ticketAddress>`, `wallet:win-streak:<round>`, `wallet:achievement:<id>`, `wallet:quest:<period>.<quest>`. Writing the same cause twice hits the same primary key.
2. **Insert-or-ignore / upsert.** `INSERT ... ON CONFLICT(id) DO NOTHING` (or `DO UPDATE ... WHERE amount IS NOT excluded.amount`) means a retry changes nothing and costs no extra row write when nothing differs.

So a crash halfway is fine: the next tick redoes the whole batch, and rows that already landed are no-ops.

### Atomic batches in D1

D1's `db.batch([...])` runs its statements in one transaction: all or nothing. The evaluator writes a wallet's ledger rows, badges, period aggregates and its new `player_progress` watermark in one batch, so the watermark can never move ahead of the rows. A test injects a failure halfway and checks the next tick resumes to the same final state.

### Rebuild equals incremental

The evaluator keeps, per round, how many tickets it saw and the rules version (`progression_rounds`). A round whose ticket count changed, or that settles before a wallet's watermark, triggers a full refold for that wallet: recompute from empty, diff against what's stored, delete stale rows, upsert changed ones. Tests check that rebuilding everything from empty gives byte-identical tables to the incremental path, and that replaying the last day twice changes nothing.

### Claims are the player's action

Challenge claims are the one ledger entry a person causes. The claim route checks the challenge is done, then inserts `wallet:quest:<period>.<quest>`. A second claim finds the row and answers `alreadyClaimed: true` (not an error), so a double tap or a retry after a network drop is safe. Refolds never delete claim rows.

## Limits

- D1 allows at most 100 bound parameters per statement, so batched inserts are chunked (`PARAMS = 90`).
- `rows_written` counts index writes too; the budget test measures the real number (about 300 for a 30-player round).
- The free plan's 50 subrequests per invocation are shared with other cron jobs, so each tick handles at most 40 wallets and 2 full refolds, and a cursor carries on next minute.

## Alternatives

- **Event-sourced counters with an "applied events" table**: works, but needs two writes per event and still can't replay a rules change. The fold plus ledger gives both.
- **Durable Object per player**: strong ordering, but uses DO requests (100k/day) for something D1 batches handle.

## Sources

- Cloudflare D1, "Query D1: batch statements", read 2026-12-04: https://developers.cloudflare.com/d1/worker-api/d1-database/#batch
- Cloudflare D1 limits (bound parameters, rows written), read 2026-12-04: https://developers.cloudflare.com/d1/platform/limits/
- SQLite, "UPSERT", read 2026-12-04: https://www.sqlite.org/lang_upsert.html
- Martin Kleppmann, *Designing Data-Intensive Applications*, ch. 11 (idempotence, deterministic derivation).
