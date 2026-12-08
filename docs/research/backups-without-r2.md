# Backups without R2

Written 2026-12-06 by workstream observability-reliability. Code to come: `.github/workflows/backup.yml`, `scripts/backup-d1.mjs`, `scripts/restore-drill.mjs`.

## The problem

The Solana program owns the money, so losing D1 cannot lose funds. It can lose what players made: profiles, follows, posts, communities, moderation history, notification settings. We need a copy that survives a bad migration, a bad deploy or a deleted database, with no card and no paid storage.

## How it works

**R2.** The R2 get-started page says you need "a Cloudflare account with an R2 subscription" and a checkout step. The billing policy names R2 among services where Cloudflare may hold the card on file. No official page I could read says "card required" in so many words (the Community thread gave 403); third-party sources say it is. This matches HUMAN-NEEDED, so R2 stays off. Subscription needed: confirmed. Card wording: not confirmed.

**Layer 1: D1 Time Travel.** Always on, free, nothing to schedule. Restore the whole database to any minute in the last **7 days on the Workers Free plan** (30 on Paid). Needs Wrangler 3.4.0+ and a production-backend database (`wrangler d1 info NAME` shows `version: production`).

```
wrangler d1 time-travel info safecrack-prod --timestamp=<RFC3339|unix>   # find the bookmark
wrangler d1 time-travel restore safecrack-prod --timestamp=<unix>        # or --bookmark=...
```

A restore **overwrites the database in place** and cancels in-flight queries. The output prints the previous bookmark, so it can be undone. It cannot clone or fork, and covers D1 only, not Durable Object data.

**Layer 2: `wrangler d1 export`.** `wrangler d1 export NAME --remote --output=file.sql` writes a SQL dump. Flags: `--table` (pick tables), `--no-schema`, `--no-data`, `--skip-confirmation`, `--local`. Docs say: a running export **blocks other database requests**; exports **are not supported for virtual tables or for databases that contain them** (FTS5 is the named example); no size limit is stated. **This hits us:** migration 0014 creates `posts_fts`, an FTS5 virtual table, so a plain export of our database is expected to fail. Whether `--table <name>` works around it is not confirmed; test it first in the drill.

**Safe plan.** `scripts/backup-d1.mjs` runs in Node (no Worker limits) and reads each "back up" table with the REST query endpoint `POST /accounts/{id}/d1/database/{id}/query`, paged by primary key, writes SQL `INSERT`s, then pipes the file through `age`. Skip `posts_fts` and its shadow tables (rebuilt by the backfill at the end of 0014). This also avoids the one long blocking export. A REST export endpoint also exists (polled, signed URL valid 1 hour); it warns the DB may not serve queries during a big export, and its token permission is not documented.

**Read-only token.** The permission list has **D1 Read** ("grants read access to D1") and D1 Edit/Write. The query endpoint accepts D1 Read. Not confirmed: that D1 Read refuses a write statement sent to `/query`. Prove it once on a scratch database before relying on it; scope the token to the one account and set an expiry.

**age.** `age -r <public key> in > out.age` encrypts to a public key; `age --decrypt -i key.txt` decrypts. `age-keygen -o key.txt` makes the pair. Install on a runner: `apt install age` works on Debian 12+ and Ubuntu 22.04+ (age README), signed by the distro; the Ubuntu package version was not confirmed (package page did not load). Fallback: the pinned release (upstream is v1.4.0) with a SHA-256 written into the workflow. Never `curl | sh`.

## Limits

| Item | Figure | Source |
|---|---|---|
| Time Travel window, Free | 7 days, to the minute, no extra cost | D1 Time Travel |
| D1 Free: size | 500 MB per database, 5 GB per account, 10 databases | D1 limits |
| D1 Free: reads, writes | 5M rows read, 100k rows written per day | D1 pricing |
| Export, import | Max SQL statement 100,000 bytes; `--file` import 5 GiB | D1 import/export |
| Export and rows read | Whether an export counts against the 5M reads: **not confirmed** (a full read of 500 MB could be a lot of rows; keep the dump to "back up" tables) | |
| Actions artifacts | 500 MB for GitHub Free and Free orgs, shared with Packages; overage $0.25 per GB-month | GitHub billing, Actions limits |
| Artifact retention | Default 90 days; per-artifact custom period is allowed; the maximum is **not confirmed** on the page read | GitHub artifacts doc |
| Actions minutes (private) | $12 a month included, about 2,000 min at $0.006 per min on a 2-core Linux runner (our arithmetic) | GitHub billing |
| Actions minutes (public) | Free | GitHub billing |
| Nightly 2-minute job | 60 min a month, about $0.36, about 3% of the allowance (assumes billing by actual minutes; rounding is not stated) | our arithmetic |

The repo `themrbads/safecrack` is public today, so minutes cost nothing now. Plan as if it goes private.

## Alternatives

| Option | Verdict |
|---|---|
| R2 target (`BACKUP_TARGET=r2`) | Off until Heris adds a card. |
| GitHub Actions nightly, encrypted artifact | Layer 2 (recommended). Needs two GitHub secrets: a D1 Read token and the age public key. |
| Local script run by Heris | Fallback. Same `backup-d1.mjs`, token from `~/.config/safecrack-cf`, output to an encrypted file on his disk. Costs Heris a minute a week and mobile data (the dump is small). |
| Commit dumps to git | No. Public repo, history never forgets. |

## How it fits Safecrack

Chat messages are **not in D1**: each room's ChatRoom Durable Object keeps them in its own SQLite (migration 0013 header). Time Travel and this backup do not cover them. Durable Object recovery was not researched here; record it as an open gap in the ADR.

Tables per migration (0004, 0005 and 0008 are not in this branch):

| Migration | Tables | Action |
|---|---|---|
| 0001 | schema_meta | skip (migrations recreate it) |
| 0002 | players, feedback | **back up** |
| 0002 | auth_nonces, sessions | skip (single-use or expiring) |
| 0003 | pools, rounds, tickets, price_snapshots, chain_events, indexed_txs, indexer_missing, indexer_cursor | **rebuild** (`scripts/reindex.mjs`) |
| 0006 | xp_ledger, achievements_earned, progression_periods, seasons, progression_events | **back up** (quest claims use claim time, so not fully derivable) |
| 0006 | player_progress, progression_rounds, progression_cursor | rebuild (cached fold state) |
| 0007 | profiles, handle_history | **back up** |
| 0009 | vault_modes | **back up** (small registry) |
| 0010 | blocks, moderators, mod_pauses, sanctions, reports, report_targets, reporter_stats, mod_log, appeals, safety_acceptances | **back up** |
| 0011 | follows, follow_seen, privacy_settings, mutes | **back up** |
| 0011 | follow_counts, player_discovery | rebuild (nightly job recounts) |
| 0011 | activities, social_state | skip (pull-on-read feed, job state) |
| 0012 | notification_prefs, notification_settings, notification_subjects, push_subscriptions | **back up** (loss makes everyone resubscribe) |
| 0012 | notifications, notification_keys, notification_counters, push_outbox, notification_jobs | skip (inbox pruned at 90 days, counters, queue) |
| 0013 | chat_rooms, chat_members, chat_requests, chat_groups, chat_settings | **back up** |
| 0014 | posts, reactions, reposts, bookmarks, media, media_usage | **back up** |
| 0014 | post_trending | rebuild |
| 0014 | posts_fts (virtual) | rebuild (backfill in 0014); blocks `wrangler d1 export` |
| 0015 | communities, community_members | **back up** |
| 0016 | round_crowd, crowd_buckets, crowd_daily | rebuild (from tickets) |
| 0016 | export_cache | skip |
| 0017 | community_invites, community_transfers, community_events, event_rsvps, community_announcements, community_interests | **back up** |
| 0017 | community_stats | rebuild |
| 0017 | community_job_state | skip |
| 0018 | board_flags | **back up** (admin review decisions) |
| 0018 | board_entries, board_daily, board_days, board_tails, board_meta | rebuild |
| 0018 | faucet_buckets, board_cursor | skip |
| 0019 | stats_tickets, stats_rounds, stats_refolds, stats_cursor, player_stats, player_stats_daily | rebuild (`scripts/rebuild-stats.mjs`) |
| 0019 | stats_guard | skip (never holds rows) |
| 0023 | chat_dm_pairs | **back up** |

Where a table is "rebuild", the drill must prove it: reindex, then compare row counts with live. Rebuild tables are the large ones, so skipping them keeps the dump small and the 500 MB artifact quota safe (30 nightly artifacts at 5 MB is 150 MB).

## Recommended decision

1. Keep R2 off; no `BACKUP_TARGET=r2` code path until HUMAN-NEEDED says a card exists.
2. Layer 1 is Time Travel (7 days). Write the restore steps into `docs/ops/runbooks/restore.md`, including the undo bookmark.
3. Layer 2 is a nightly `backup.yml` (cron at an odd minute, not on the hour, to avoid the start-of-hour delay) that runs `backup-d1.mjs`, encrypts with `age`, uploads one artifact with a 30-day retention, then deletes nothing else. It uses a D1 Read token and the age public key (the private key stays offline with Heris). Install age with `apt`.
4. Do not rely on `wrangler d1 export` of the whole DB while `posts_fts` exists; use the per-table query script. Test `--table` as a second path in the drill.
5. Fallback: Heris runs the same script locally.
6. Record the artifact size, run time and Actions minutes in `docs/ops/drills/`. Open items: Durable Object chat data, whether D1 Read blocks writes.

## Sources (read 2026-12-06)

- D1 Time Travel: https://developers.cloudflare.com/d1/reference/time-travel/
- D1 import and export: https://developers.cloudflare.com/d1/best-practices/import-export-data/
- Wrangler D1 commands: https://developers.cloudflare.com/workers/wrangler/commands/d1/
- D1 REST export: https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/export/
- D1 REST query: https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/query/
- API token permissions: https://developers.cloudflare.com/fundamentals/api/reference/permissions/
- D1 limits and pricing: https://developers.cloudflare.com/d1/platform/limits/ and https://developers.cloudflare.com/d1/platform/pricing/
- R2 get started: https://developers.cloudflare.com/r2/get-started/; R2 pricing: https://developers.cloudflare.com/r2/pricing/; billing policy: https://developers.cloudflare.com/billing/understand/billing-policy/
- age: https://github.com/FiloSottile/age
- GitHub Actions billing: https://docs.github.com/en/billing/concepts/product-billing/github-actions
- GitHub Actions limits: https://docs.github.com/en/actions/reference/limits
- Artifact retention: https://docs.github.com/en/actions/how-tos/manage-workflow-runs/remove-workflow-artifacts
- Repo files read: `workers/platform/migrations/*.sql`, `scripts/reindex.mjs`, `docs/roadmap/HUMAN-NEEDED.md`
