# Leaderboards on D1 and the Workers free plan

Written 2026-12-04 by workstream leaderboards. Code: `workers/platform/src/leaderboards/` (job, rebuild, SQL), `workers/platform/src/routes/leaderboards.ts`, migration `0018_leaderboards.sql`. Decision: `docs/adr/0011-leaderboard-ranking-and-wash-tails.md`.

## The problem

A board is a sorted list over every ticket in a period. Sorting on every page view would read every ticket each time. On the free plan that runs out fast: D1 gives 5M row reads and 100k row writes a day, a Worker gets 10 ms of CPU, and the cron's one invocation shares 50 subrequests with the indexer and every other job.

## Options

| Design | Reads per view | Problem |
|---|---|---|
| Aggregate on request | every ticket in the period | 1,000 views × 10,000 tickets = 10M reads: over the daily limit. |
| Redis sorted set (the classic answer) | log n | Not free on Cloudflare; would be an outside paid service. |
| KV per board | 1 | Free KV allows only 1,000 writes a day, so boards could change 1,000 times a day in total, and KV is eventually consistent (up to 60 s). |
| Durable Object holding the board in memory | 1 request | Free DO requests are 100k a day for everything (rate limits, vault rooms). Reads could go there, but rebuilding still needs D1. |
| **Precomputed top 200 in D1, rebuilt by cron** (chosen) | about 1 per row shown | The board is a few minutes behind, which is fine: vaults settle every 15 minutes. |

## How ours works

1. **Change feed, not polling.** The cron job reads new rows of the indexer's `indexed_txs` by rowid, like the profiles rollup does. A transaction that settled a vault (`rounds.closed_sig`), or put a ticket into an already-settled vault (backfill), marks that vault's day, week, month and all-time boards **dirty** in `board_meta`. If the row at the saved rowid has a different signature, the read model was rebuilt, so the job starts over.
2. **Rebuild = one aggregate query.** For a dirty board, one SQL statement groups settled tickets in the period by wallet: tickets, correct calls (a popcount of picks vs result written in SQL, because SQLite has no XOR), perfect tickets, the previous period's numbers, best streak (a window-function "gaps and islands" query: row numbers per wallet minus row numbers per wallet-and-hit give one group per run), and distinct tailers. The ranking (Wilson, tie-breaks) runs in JavaScript over the result.
3. **Write only what changed.** The job reads the board's stored rows, compares, and upserts only rows whose rank or numbers moved, deletes rows that fell out, and updates `board_meta`, all in **one `db.batch`**. D1 runs a batch as one SQLite transaction: if any statement fails, nothing is applied, so a failed rebuild leaves the old board whole (tested).
4. **Reads.** `GET /api/v1/leaderboards/:scope/:period` reads the `board_meta` row first and answers `304 Not Modified` when the client's ETag matches, without reading any rows. Otherwise one indexed query (`scope, period_key, metric, rank`) returns up to 200 rows. The last answer per URL stays in the isolate's memory for 15 s. The Cache API isn't used: it does nothing on `*.workers.dev`.
5. **"My rank" below 200.** In the top 200 it's the stored row. Below, the Worker reads your own tickets for the period, then counts wallets that beat you in `player_stats_daily` (profiles-stats' daily totals). Wilson needs `sqrt`, which D1 has (math functions are enabled). When that table isn't there yet, the answer says `approx: true` and "beyond 200 of N".

## Budget (Workers Free)

- **Per tick:** about 4 to 7 D1 calls: feed read (1 batch), link checks (1 batch, only when new tails arrived), cursor and dirty marks (1 batch), and 2 board rebuilds of 2 calls each. CPU: JS ranking over the wallets in a period, well under a millisecond at devnet sizes.
- **Reads:** each rebuild reads the tickets in its period. With rounds every 15 minutes and four boards per settle: at 1,000 tickets a day that's roughly 0.5k (day) + 3.5k (week) + 15k (month) per settle × 96 settles, plus all-time at most every 15 minutes. That is about 2M reads a day at 1,000 tickets a day and about 0.2M at today's devnet volume. **Next step when volume grows:** keep per-wallet daily totals and build week, month and all-time from them (wallets × days instead of tickets), or reuse `player_stats_daily` once it carries perfect tickets and streaks.
- **Writes:** only changed rows. A busy day moves maybe a few hundred rows per board, a few thousand a day in total.
- **Board views:** a 304 costs 1 read, a full page up to 201 reads. 10k views a day with the 15 s isolate cache stays well under 2M.

## Scopes

The tables and the API carry `scope` (`global`, `community:<id>`, `tournament:<id>`, `team:<id>`). Only `global` is filled now. Communities, tournaments and teams call `rebuildScope(db, scope, members, now)` (all four open periods) or `rebuildBoard(db, scope, period, { members, now })` with their member list (passed to SQL as one JSON parameter through `json_each`, so the 100-parameter limit doesn't apply). The same `board_meta` row gives participation (players, tickets) and accuracy totals for that scope.

## Sources (read 2026-12-04)

- D1 limits (50 queries per invocation, a batch counts once, 100 bound parameters): https://developers.cloudflare.com/d1/platform/limits/
- D1 `batch()` is one transaction and rolls back on failure: https://developers.cloudflare.com/d1/worker-api/d1-database/
- D1 SQL support (math functions, JSON): https://developers.cloudflare.com/d1/sql-api/sql-statements/
- Workers pricing and free limits: https://developers.cloudflare.com/workers/platform/pricing/
- KV limits (1,000 writes a day on Free): https://developers.cloudflare.com/kv/platform/limits/
- SQLite window functions: https://www.sqlite.org/windowfunctions.html
- HTTP conditional requests (ETag, 304): https://developer.mozilla.org/en-US/docs/Web/HTTP/Conditional_requests
