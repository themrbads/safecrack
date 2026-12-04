# Exporting datasets cheaply from D1

Written 2026-12-04 by workstream insights. Code: `workers/platform/src/insights/exports.ts`, `workers/platform/src/routes/insights.ts` (the `/exports/*` routes), table `export_cache` in `migrations/0016_insights.sql`. Decision: [ADR 0008](../adr/0008-insights-exports.md).

## The problem

Roadmap 6.4.08 asks for downloadable history: vaults, crowd splits and prices as CSV and JSON, plus a player's own tickets. Exports are the most expensive thing the Worker does. One request can ask for months of rows. On the free plan we have:

| Limit (Workers Free, D1 Free) | Value | What it means for exports |
|---|---|---|
| CPU per request | 10 ms | Can't build a 5,000-row file in memory and then format it all at once. |
| D1 rows read per day | 5,000,000 | D1 counts every row a query **scans**, not rows returned. An unindexed filter on a big table can eat this. |
| D1 rows written per day | 100,000 | Caching every export in D1 would cost writes. |
| D1 max row / string size | 2 MB | A cached file must stay under this. We cap at 1.5 MB. |
| Bound parameters per query | 100 | Keyset cursors only, no `IN (…5,000 ids)`. |
| KV writes per day | 1,000 | Too few to cache exports in KV. |
| Cache API | does nothing on `*.workers.dev` | Our staging host is workers.dev, so `caches.default` can't help. |

R2 has a free tier but needs a card on file to enable, so it's out (AGENTS.md: $0, no card).

## How the export works

1. **The date range is required.** `from` and `to` (a date or unix seconds), `to > from`. With no range, the request is refused with 400. That stops "give me everything" requests.
2. **Keyset paging, not OFFSET.** Rows come ordered by `(lock_ts, round)` from the index `idx_round_crowd_lock`. The next page starts strictly after the last row's key: `WHERE lock_ts > ? OR (lock_ts = ? AND round > ?)`. OFFSET makes D1 scan and throw away every skipped row; keyset reads only what it returns.
3. **At most 5,000 rows per file, fetched 500 at a time.** The response is a `ReadableStream`. Each chunk runs one query (for prices, a second one for that chunk's snapshots), formats 500 lines and hands them to the stream. CPU per chunk stays small, and the client starts receiving bytes at once. We ask for `500 + 1` rows to know if there's more without an extra count query.
4. **A readable next cursor.** It is `lock_ts:round` of the last row, which is also the first two columns of that row, so a person can continue by hand. JSON carries it as `"next"`, and a cached CSV sends it in `X-Next-Cursor`. A streamed CSV can't know the cursor until the end, so CSV users take the last row's first two columns.
5. **Reproducibility.** Every file names the indexer head it was built from: the `X-Indexer-Cursor` header, `meta.indexerCursor` in JSON, and `head-<12 chars>` in the CSV file name. Two downloads with the same head and range are the same bytes.

## Caching without the Cache API

- **HTTP caching first.** The ETag is a SHA-256 of the dataset, format, range, limit and cursor. For a range that is not final yet (an open vault, unfinished backfill, or an unrolled event in it), the ETag also includes the rollup cursor, so it changes when new data lands. The rollup version is part of every ETag, so a change to the rollup refetches old files. A matching `If-None-Match` gets a 304 for free: no D1 reads beyond the cursor row. Final ranges get `Cache-Control: public, max-age=86400`, live ones 60 s.
- **A D1 cache for repeated big ranges.** When a range is final (`to` more than 2 h ago, backfill done, no open or unrolled vault in it), the finished file is written to `export_cache` after it has been streamed (`waitUntil`, so the user doesn't wait). This only happens if the file is under 1.5 MB. The next identical request reads **one row** instead of thousands. Rows older than 30 days are deleted on write, so the table stays small. That's one write per distinct final export: tiny next to the 100k daily writes.
- **Not cached:** live ranges (they change) and personal ticket exports (private, `no-store`).

## Abuse limits

- **Per IP:** 6 exports a minute (Durable Object rate limiter, exact across locations).
- **Everyone together:** 100 uncached exports a day (`spendBudget("exports")`). Cache hits and 304s don't spend it.
- **Personal ticket export:** needs a session; 6 a minute per wallet; 500 rows a page with a cursor; 500 pages a day for everyone (`spendBudget("exports-me")`).
- **Cheap reads** (`/rounds`, `/insights/*`) have a per-isolate 120 a minute per IP.

### What a full export costs

| File (5,000 rows) | Rows read in D1 | Why |
|---|---|---|
| crowd | ~5,000 | `round_crowd` only |
| rounds | ~10,000 | plus a primary-key lookup in `rounds` per row |
| prices | ~25,000 | plus about 4 `price_snapshots` per vault |

100 worst-case prices files a day ≈ 2.5M reads, half the daily allowance. At 96 vaults a day, 5,000 rows is 52 days of history, so most real exports are far smaller.

### At 80% of the daily D1 reads

Set the Worker var `EXPORTS_MODE=cached`. Exports then answer only from `export_cache` (and 304s). A request that would need fresh reads gets 503 with a clear message, while the game and the indexer keep their reads. The orchestrator flips it from the Cloudflare dashboard's D1 metrics (or a Grafana alert when observability lands); it's a var, so no deploy is needed. See the ADR.

## CSV details that bite

- RFC 4180: fields with a comma, quote, CR or LF are quoted, quotes doubled, rows end with CRLF. A header row comes first.
- **Formula injection.** A spreadsheet runs a cell starting with `=`, `+`, `-` or `@` as a formula (OWASP "CSV Injection"). Our text cells are mostly addresses and labels, but the defence is cheap: text starting with one of those (or a tab or CR) gets a leading `'`. Numbers are written as numbers, so negative price moves stay numeric.
- JSON is `{"meta": {...}, "items": [ ... ], "rows": N, "next": ...}`, streamed the same way.

## Alternatives considered

| Option | Why not |
|---|---|
| Pre-built daily files in R2 | Needs a card to enable R2. |
| Pre-built daily files in D1 | One row per day per dataset is cheap, but a range export would stitch many rows, and the rollup tick has no CPU to spare. Revisit if exports get popular: build yesterday's file in a quiet cron minute. |
| D1 FTS5 for keyword search in history | Question text comes from the pool's leg config, so a keyword filter over the few pools is enough. FTS5 would add a write per vault and a virtual table for no gain. |
| `OFFSET` paging | Scans the skipped rows: a page deep in history costs as much as everything before it. |
| Workers Rate Limiting binding | 10 s or 60 s windows only, per location; we need a daily budget. |

## Sources (read 2026-12-04)

- D1 limits: https://developers.cloudflare.com/d1/platform/limits/
- D1 pricing and how rows read are counted: https://developers.cloudflare.com/d1/platform/pricing/
- Workers limits (CPU, subrequests): https://developers.cloudflare.com/workers/platform/limits/
- Cache API on workers.dev: https://developers.cloudflare.com/workers/runtime-apis/cache/
- Streams in Workers: https://developers.cloudflare.com/workers/runtime-apis/streams/
- RFC 4180, CSV: https://www.rfc-editor.org/rfc/rfc4180
- OWASP, CSV Injection: https://owasp.org/www-community/attacks/CSV_Injection
- Keyset pagination ("seek method"): https://use-the-index-luke.com/no-offset
- CC0 1.0: https://creativecommons.org/publicdomain/zero/1.0/
