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
1. Download the newest `d1-backup-*.age` artifact from the `backup` workflow run (needs repo access).
2. Decrypt with the **private** age key, which Heris keeps offline: `age -d -i key.txt file.age > dump.json`. Never put the key on a shared machine.
3. Restore into a scratch database first: `node scripts/restore-drill.mjs --dump dump.json` (creates a scratch D1, imports, checks table counts and checksums). Only then import into the real database, table by table.

## What is not in either backup
- **Chain-derived tables** (pools, rounds, tickets, prices, claims): rebuild from the chain with `node scripts/reindex.mjs` after the restore. The program is the source of truth for money and results.
- **Sessions, sign-in nonces and rate-limit rows:** players sign in again.
- **Chat messages:** they live in each `ChatRoom` Durable Object's own SQLite, outside D1, so no backup covers them. Treat chat history as disposable after a loss.

## Targets
RTO (time to restore) and RPO (data lost) are measured in the drill; see `docs/ops/drills/`.

**Who:** Heris with the orchestrator. Agents never run a restore against staging or production.
