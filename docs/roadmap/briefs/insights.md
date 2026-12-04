# Brief: insights (Wave 2)

Read `AGENTS.md` first. Tracker rows: workstream `insights` (Parts 6.1, 6.3, 6.4, including exports).

## Goal
Show what the crowd is doing and how it did: YES and NO split per call, how it moved before lock, how often the majority was right, and a searchable, exportable history of every vault.

## You own
- `workers/platform/src/routes/insights.ts` (plus one mount line), `workers/platform/src/insights/` (crowd rollups, compare, search, export)
- `app/src/features/insights/` (routes `/insights` and `/vault/:roundId`, the placeholder app-foundation left; compare panel; history search; export buttons)
- Your D1 migrations (`wt claim d1`), research notes and ADRs on crowd analytics and exports.

## Consumes
- `indexer`: `rounds`, `tickets` (picks, block time), `price_snapshots`, the round `pick_counts` snapshot (see its PR for exact columns). Everything here is computed from them. The live crowd already streams through `realtime`'s `VaultRoom`; don't duplicate it, reuse `packages/shared/src/realtime*.ts` types for the live number on the round page.
- `profiles-stats`: `packages/shared/src/stats.ts` and the personal stats rows for "me vs crowd". `vault-modes`: `modeForPool()` for crowd performance by vault type (classic only until it lands).
- `platform-core`: `requireSession`, rate limiter. `app-foundation`: router, Query, `useFlag`.
- Later: `social-graph` (followed players), `communities`, `tournaments`. The compare endpoint takes a list of wallets or a scope, so it already works for them; the "followed players", community and tournament entries show "coming soon" until those exist (F6.3.02 to F6.3.04 stay `review` with that note).

## Build
1. **Crowd rollups:** `round_crowd` (round id, per leg yes and no counts, total tickets, majority pick per leg, majority correct per leg, closed at), `crowd_buckets` (round id, minute offset before lock, cumulative yes per leg, tickets) for sentiment over time and "changes before lock", and `crowd_daily` (day, asset, mode, rounds, majority-correct count, calls). A job in the `jobs.ts` registry (created by whichever Wave 2 workstream merges first) reads new tickets and rounds by cursor and upserts idempotently (a ticket id is counted once).
2. **Crowd metrics (6.1):** YES/NO distribution and percentages per leg, sentiment curve, shift before lock (first-half vs last-half of the window), historical consensus (how often the crowd agreed above 70%), majority vs minority positioning and which side was right, crowd accuracy overall, by asset and by mode.
3. **Compare (6.3):** `GET /api/v1/insights/compare?wallet=me&against=crowd|wallets|scope` returns your accuracy beside the crowd's over the same rounds, how often you went with the majority and how that did, and your hits when you went against it. Cap the wallet list at 20. Needs a session for `me`; public for other wallets that haven't hidden their profile.
4. **History (6.4):** `GET /api/v1/rounds?asset&mode&from&to&result&q&cursor` over indexed filters (asset, date range, mode, outcome pattern, price move bucket, "crowd was wrong"). Question text is generated from leg config, so search by asset and keyword needs only filters; use D1 FTS5 only if the research note shows it works and costs few writes. Round detail `GET /api/v1/rounds/:id` returns the question set, price path, final crowd split, outcome, winners count. Player performance history comes from `profiles-stats`; link, don't copy.
5. **Exports:** `GET /api/v1/exports/rounds.csv` and `.json` (and `crowd`, `prices`) with date-range required, at most 5,000 rows per request and a `next` cursor, streamed in chunks of 500 so CPU stays low. Include a header row, a data dictionary at `/api/v1/exports/schema`, and a note that the data is public chain data (CC0 or similar; put the choice in the ADR). A personal export `GET /api/v1/exports/me/tickets.csv` needs a session. The reproducibility line: each file carries the indexer cursor it was built at.
6. **App:** `/insights` with the crowd today (split bars per call, reuses design tokens, no chart library), sentiment sparkline, consensus record, compare panel, history table with filters and export buttons; `/vault/:roundId` round page (question set, price path, crowd split over time, outcome, your ticket if any). Phone layout is cards, desktop is two columns. Words: vault, pot, call, ticket.
7. **Flag:** `insights` (off by default), Worker var `FEATURE_INSIGHTS=off`.

## Budget and abuse
- Rollup writes: about one `round_crowd` row per round plus about 15 bucket rows per round, a few hundred a day. Reads of precomputed rows only; never scan `tickets` per request.
- Exports are the expensive path: require a date range, 5,000-row cap, per-IP rate limit, `Cache-Control` plus ETag (Cache API is a no-op on workers.dev, so for repeated identical big ranges store the finished chunk in D1 or R2 if free without a card; no KV writes in the hot path, 1k a day). Say in the ADR what happens when D1 reads are 80% used (switch exports to the cached chunks only).
- Crowd numbers are display data. Nothing here decides a payout. Don't expose a live "which way the crowd leans" feed that lets someone copy the majority after lock; before lock it is public already by design (roadmap 6.1), but keep the existing crowd view's timing rules.

## Done when
- Rollups for all indexed history equal a direct count from `tickets` for 10 sampled rounds (test with fixtures); running the job twice changes nothing; rebuild equals incremental.
- Tests: percentages when a leg has zero tickets, sentiment bucket edges at lock, majority tie (50/50) handled and labelled, compare with no shared rounds, 21 wallets rejected, unauthorised `me` (401), export over the row cap (400) and cursor continuity (no gaps, no duplicates), CSV escaping (quotes, commas), search with no results, rollup failing halfway resumes.
- Playwright: open `/insights` and a round page, run a search, trigger a CSV export with a mocked API at 400 and 1280 px; flag off shows the placeholder.
- Research notes: crowd-wisdom statistics and majority-vs-minority analysis, exporting datasets cheaply on D1. ADR: export format, limits and data licence. CURRICULUM rows 13.11.29 to 13.11.37 (shared with profiles-stats, add your links), 13.11.01 (event tracking for insight views), and the Oracles and Market Data rows on price history filled.
