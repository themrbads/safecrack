# Restore the database

Read `docs/research/backups-without-r2.md` first (why two layers). Two layers, in order of preference.

## Layer 1: D1 Time Travel (7 days, whole database, in place)
```
wrangler d1 time-travel info DB --env staging
wrangler d1 time-travel restore DB --timestamp=2026-12-06T10:30:00Z --env staging
```
It overwrites the live database with how it looked at that second, and prints a bookmark to undo the restore. Use for "a bad migration or bug wrote garbage an hour ago".

## Layer 2: the nightly encrypted dump (30 days)
Used when Time Travel is not enough (older than 7 days, or one table).
1. Download the newest `safecrack-d1-backup` artifact from the `backup` workflow run (needs repo access). It holds `safecrack-DATE.sql.age` and `safecrack-DATE.manifest.json`.
2. Decrypt with the **private** age key, which Heris keeps offline: `age -d -i key.txt -o dump.sql safecrack-DATE.sql.age`. Never put the key on a shared machine.
3. Restore into a scratch database first: `node scripts/restore-drill.mjs --remote --dump safecrack-DATE.sql.age --identity key.txt` (creates a scratch D1 named `safecrack-drill-<time>`, applies the migrations, imports, compares row counts and checksums with the manifest, deletes it). Only then import `dump.sql` into the real database (`wrangler d1 execute DB --remote --file dump.sql`; it uses `INSERT OR REPLACE`, so it is safe on a database that already has migrated tables). Needs `CF_ACCOUNT_ID` and a D1 Edit `CF_API_TOKEN` in the environment.

## What is not in either backup
- **Chain-derived tables** (pools, rounds, tickets, prices, claims): rebuild from the chain with `node scripts/reindex.mjs` after the restore. The program is the source of truth for money and results.
- **Sessions, sign-in nonces and rate-limit rows:** players sign in again.
- **Chat messages:** they live in each `ChatRoom` Durable Object's own SQLite, outside D1, so no backup covers them. Treat chat history as disposable after a loss.

## Targets
RTO (time to restore) and RPO (data lost) are measured in the drill; see `docs/ops/drills/`.

**Who:** Heris with the orchestrator. Agents never run a restore against staging or production.
