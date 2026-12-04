# 0008. Insights: crowd rollups, export format, limits and data licence

- Status: proposed (2026-12-04)
- Decides: brief `insights` (TRACKER F6.1.*, F6.3.*, F6.4.*); the rollup design and the export contract in one record, because `wt claim adr` gives one number per task
- Deciders: insights agent; reviewed by the orchestrator
- Research: [crowd-wisdom-statistics](../research/crowd-wisdom-statistics.md), [d1-dataset-exports](../research/d1-dataset-exports.md)

## Context

Insights shows how the crowd calls each vault and whether it is right. It also lets anyone search and download vault history. The inputs are the indexer's read model (`rounds.pick_counts`, `tickets`, `price_snapshots`), which can be rebuilt from chain (ADR 0003). The Worker shares 10 ms CPU and 50 subrequests per cron tick with the indexer, and D1 has 5M reads and 100k writes a day.

## Decision 1: precomputed rollups, recomputed, never incremented

- **Tables** (migration 0016):
  - `round_crowd`: one row per vault, holding the split, majority, decided and consensus masks, result, majority right, crowd wrong, price moves and market condition.
  - `crowd_buckets`: per-vault ticket counts in 2-minute buckets before the lock.
  - `crowd_daily`: per UTC day × asset (SOL, BTC, pair, other, ALL) × mode.
- **Job `insights.crowd`** sits in the `jobs.ts` registry and runs every minute when `FEATURE_INSIGHTS=on`:
  - **Cursor:** it follows `chain_events.rowid` from a cursor row in `indexer_cursor`.
  - **Backfill:** a one-time backfill walks old vaults by address.
  - **Sweep:** every 10 minutes (UTC minute % 10 = 7) it rechecks open and recent vaults and fills gaps (a lock time or prices the indexer filled in later).
  - **Limit:** at most 20 vaults per tick.
- **Days:** a day of `crowd_daily` is rebuilt only when a vault's settled numbers change (an event on an open vault dirties nothing). Dirty days are saved in the `insights_days` cursor and the oldest 8 are rebuilt per tick, in two D1 calls whatever the number, so a long backfill never passes the 50-subrequest limit and no day is lost. The dirty-days cursor is written in the first batch of a chunk, before the rows and before the event or backfill cursor, so a run that dies between batches can only over-dirty a day, never lose one. A run also spends at most 14 D1 calls on events, backfill and sweep (`RUN_CALLS`; a 10-round chunk costs up to about 7), plus about 4 for cursors and days: near 25 of the 50 subrequests the indexer and the other jobs share.
- **Safe to run twice.** Rows are recomputed from the source and upserted with `WHERE ... IS NOT excluded...`, so an unchanged row is never written. The cursor moves in the same D1 batch as the rows it covers, so a failed run resumes where it stopped. Tests prove all of these:
  - two runs give the same rows
  - rebuild equals incremental
  - a failure mid-run recovers
- **Buckets are per bucket, not cumulative.** The running total is summed on read. A cumulative row would need rewriting for every later bucket.
- **Off-chain stays analytics.** Nothing here decides who gets paid (AGENTS.md, roadmap 17.1). `resetCrowdRollup` clears it and the job rebuilds it.

Rejected:

- Queue consumers per event. They cost Queue ops (10k a day) for data that is fine a minute late.
- Counting in PostHog. That is analytics only, not public data.
- Computing everything on read. It reads every ticket on each page view.

## Decision 2: export format

- **Datasets:**
  - `rounds`: vault, pool, mode, state, tickets, pot, winners, result, majority right, crowd wrong, market
  - `crowd`: per call, yes, no, majority and consensus, plus the result
  - `prices`: SOL and BTC start, end and move in bps
  - `me/tickets`: your tickets, needs a session
- **Formats:** CSV (RFC 4180, header row, CRLF, formula-injection guard) and JSON (`{meta, items, rows, next}`). Column names and types are the same in both. They are described at `GET /api/v1/exports/schema`, the data dictionary.
- **Keys:** every row starts with `lock_ts, round, round_id`. Rows are ordered by `(lock_ts, round)`. The next cursor is `lock_ts:round` of the last row.
- **Reproducibility:** each file carries the indexer head it was built at: the `X-Indexer-Cursor` header, `meta.indexerCursor` and the file name.

## Decision 3: limits

| Limit | Value |
|---|---|
| Date range | required, `to > from` |
| Rows per file | 5,000 max (`limit`, default 5,000), with a next cursor |
| Chunk | 500 rows per query, streamed |
| Per IP | 6 exports a minute (Durable Object limiter) |
| Everyone | 100 uncached exports a day; cache hits and 304s are free |
| Personal tickets | session required, 500 rows a page with a `cursor` (`x-next-cursor`), 6 a minute and 20 pages a day per wallet, 500 pages a day for everyone (`exports-me`), `private, no-store` |
| HTTP caching | ETag (SHA-256 of the request, the rollup version, and the rollup cursor while the range is live), 304 on match; `max-age` 86,400 s for final ranges, 60 s for live ones |
| D1 cache | `export_cache`, for final ranges under 1.5 MB, pruned after 30 days. A range is **final** only when it ended 2 h or more ago, backfill is done, no vault in it is open (in `rounds` or `round_crowd`) and no unrolled chain event touches it |
| Compare | at most 5 other wallets (the subject is never counted twice) and the last 200 tickets each; by-address lookups 10 a minute per IP and 200 multi-wallet compares a day for everyone; `wallet=me` needs a session |
| History | `/rounds` with no `from`/`to` looks back 30 days, a lone `to` means the 30 days before it, and any window over 90 days (`from=0` included) is a 400. Mode and crowd filters only scan inside that window (indexes on `(pool, lock_ts)`, `(state, lock_ts)`, `(crowd_wrong, lock_ts)`); a wallet's tickets are shown only to a signed-in owner (`?wallet=` is ignored) |

Worst case: 100 full prices files ≈ 2.5M D1 rows read, half the daily allowance. Typical files are far smaller (5,000 rows is 52 days of vaults).

### Privacy (review of PR #22)

A wallet is **hidden** when its profile has `wallet_visibility = 'hidden'` or `profile_visibility = 'private'` (profiles core). Lookups by address in compare, for the subject and for `wallets=`, answer **404 "Wallet not found"** for a hidden wallet. The whole call fails, so there is no partial result and no count of what was left out. Your own wallet (`wallet=me`) is never hidden from you. A ticket's poster (the wallet you tailed) is blanked in the round page and in your ticket export when that wallet is hidden. If the check cannot run (for example the table is missing), every wallet asked about counts as hidden: it fails closed.

### Cookies and CORS

The Worker serves the app (static assets), so the signed-in app is **same-origin** and the session cookie is first-party (`app/src/lib/auth.ts` says the same: sign-in does not work from the GitHub Pages copy). Public reads (`/rounds/*`, `/insights/crowd`, exports) answer `access-control-allow-origin: *`, and browsers refuse `*` together with credentials, so the app sends the cookie (`credentials: "include"`) only on calls that need it: the round page and the compare card when signed in. The compare card then asks for `wallet=me`, so a wallet with a private profile still sees its own card; signed-out visitors look up by address like anyone else.

### D1 read budget

Indexes in 0016 (`round_crowd(round_id, pool)`, `(pool, lock_ts)`, `(state, lock_ts)`, `export_cache(created_at)`) keep each query a seek. Worst cases a day: compare 200 × 6 wallets × ~400 rows ≈ 480k reads; personal exports 500 pages × ~1,000 rows ≈ 500k; the public exports ≈ 2.5M. Together that stays under the 5M daily reads.

## Decision 4: what happens at 80% of daily D1 reads

Set the Worker var **`EXPORTS_MODE=cached`**. While it is set:

- exports answer only from `export_cache`, or with 304 to a matching ETag
- any request that would read fresh rows gets **503** ("Exports are limited to cached ranges right now") with `retry-after`
- `/rounds`, `/insights/*` and the game keep working; they are small, indexed reads

The orchestrator sets it (a var, no code change) when D1 metrics show 80% of the day's reads, and removes it at 00:00 UTC. Until alerts exist (observability workstream), this is a manual check. If it happens often, the next step is to prebuild yesterday's file once a day in a quiet cron minute.

## Decision 5: licence CC0 1.0

The exported data is facts derived from public devnet transactions: tickets, results and Pyth prices as recorded on chain. Safecrack adds no creative work to it.

- **CC0 1.0** waives every right we might have, so anyone can reuse it without asking or crediting. That fits "anyone can verify" (roadmap 17.1) and research use.
- Each file says so (`license: CC0-1.0`, `X-Data-License`, the schema page).
- Pyth's price data is published under its own terms. We export the prices as recorded in our vault accounts at settlement, with a note pointing to Pyth for the source.

Rejected:

- CC BY 4.0. Attribution would be fair, but it's hard to enforce on chain data and it puts off quick reuse.
- ODbL. Its share-alike rule is too heavy for a play-money game dataset.

## Consequences

- New Worker vars: `FEATURE_INSIGHTS` (default `off`) and `EXPORTS_MODE` (unset; `cached` at 80% reads). No new queue, KV namespace, R2 bucket or secret.
- Turning insights on means applying D1 migration 0016 and setting `FEATURE_INSIGHTS=on`. The job backfills by itself, 20 vaults a minute.
- Followed players, community and tournament comparisons answer "coming soon" until social-graph, communities and tournaments ship their tables. The API shape already takes `against=`.
- Player performance history (F6.4.06) lives in profiles-stats. Insights links to it rather than copying it.
