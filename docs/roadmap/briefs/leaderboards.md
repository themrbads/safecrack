# Brief: leaderboards (Wave 2)

Read `AGENTS.md` first. Tracker rows: workstream `leaderboards` (Part 5.4: F5.4.01 and F5.4.07 fully; F5.4.02 to 06, 08, 09 as the scope engine, see below).

## Goal
Fair rankings players trust: global and individual leaderboards by period, built so cheap tricks (one lucky ticket, a second wallet tailing the first) don't win. The engine takes a scope, so communities, tournaments and teams plug in later without a rewrite.

## You own
- `workers/platform/src/routes/leaderboards.ts` (plus one mount line), `workers/platform/src/leaderboards/` (ranking math, snapshot job, abuse checks)
- `app/src/features/leaderboards/` (route `/leaderboard`, rank chip component)
- Your D1 migrations (`wt claim d1`), research notes and ADRs on ranking and anti-cheat.

## Scope split (resolves the tracker)
The tracker puts F5.4.02 to 06, 08, 09 here, but their data belongs to Wave 3 and 4. This brief builds **scope = `global | community:<id> | tournament:<id> | team:<id>`** into the tables, the API (`?scope=`) and the UI, with only `global` populated. `communities`, `tournaments` and `teams` supply their member lists and call `rebuildBoard(scope, members)`. Those rows go to `review` with the note "engine done, scope data comes from W3/W4" and `shipped` only when the owning workstream wires them. Community participation and accuracy statistics (5.4.08 and 5.4.09) are the same metrics over a member list.

## Consumes
- `indexer`: `tickets`, `rounds` (see its PR). `profiles-stats`: `packages/shared/src/stats.ts` (Wilson bound, accuracy), handle and display name for rows, and the profile link. `progression`: nothing required.
- `platform-core`: `requireSession` for "my rank", the rate limiter. `app-foundation`: router, Query, `useFlag`. `vault-modes`: `modeForPool()` for "by mode" boards (classic only until it lands).
- `chain-v2` threat-model note on wash-tailing (a poster tagging their own second wallet). Read it and follow whatever it says.

## Build
1. **Metrics:** accuracy (Wilson lower bound at 95%, so 5 of 5 doesn't beat 80 of 100), perfect tickets, correct calls, volume (tickets), best streak, and "improved most" for new players. Default sort is Wilson accuracy with a minimum of 20 calls in the period. Ties break by volume, then earliest.
2. **Periods:** daily, weekly, monthly, all-time (and a `season` key from `progression`'s seasons table when it exists). UTC boundaries.
3. **Tables:** `board_entries` (scope, period_key, metric, wallet, score, rank, calls, correct, updated_at), top 200 per board only, plus `board_meta` (scope, period_key, computed_at, row count). A job in the `jobs.ts` registry (created by whichever Wave 2 workstream merges first) recomputes the open periods after each settled round, from `tickets` in that period via an aggregate query run once per tick, not per request.
4. **API:** `GET /api/v1/leaderboards/:scope/:period?metric&limit&cursor` and `GET /api/v1/leaderboards/:scope/:period/me` (session; returns your rank even beyond 200 using a count query on `player_stats_daily`, see profiles-stats, or an `approx` flag if that table isn't there yet). Response carries `computed_at` and an ETag; 304 on match.
5. **Anti-sybil and wash-tailing:**
   - A ticket that tails (poster = another wallet) counts for the **poster's** originality score only if the poster isn't linked to the tailer. Links come from: the burner-to-wallet link from `platform-core` or `app-foundation`, wallets funded from the same faucet claim IP bucket, and wallets that only ever tail one poster. A linked tailer's tickets are excluded from rank (kept in stats) and logged in `board_flags`.
   - Minimum calls to appear, one row per wallet, opt-out switch (`hide_from_boards`) on the profile that removes the row from public boards (the number still exists on chain; say so).
   - Flagged wallets go to a review list (`/api/v1/admin/leaderboards/flags`, admin allowlist from env `ADMIN_WALLETS`). No automatic bans. Write the exact rules and their false-positive cost in the ADR.
6. **App:** `/leaderboard` with period tabs, metric switch, my-rank pinned row, rows that link to `/u/:handle`; rank chip other pages can import; phone layout is a list, desktop a table. Empty and stale states ("updated 2 minutes ago", "not enough calls yet").
7. **Flag:** `leaderboards` (off by default), Worker var `FEATURE_LEADERBOARDS=off`.

## Budget and abuse
- A board read is one D1 query of at most 200 indexed rows (about 200 reads): at 10k board views a day that's 2M reads, so also keep the last response in the isolate for 15 s and serve 304s. Don't use KV for boards (1k writes/day); don't rely on the Cache API (no-op on workers.dev).
- Recompute writes only changed ranks (compare, then `db.batch`), at most a few thousand rows a day.
- Rankings are display only. They never pay anyone. If a later tournament pays by rank, `tournaments` uses its own public deterministic script, not these tables.

## Done when
- A board rebuilt from scratch equals the incrementally updated one (test), and two runs give identical rows.
- Tests: Wilson ordering (5/5 below 80/100), minimum-calls cutoff, tie-breaks, period boundary, wash-tail pair excluded and logged while a normal tailer stays, opted-out wallet absent, `me` rank beyond 200, empty board, stale snapshot flagged, recompute failing midway keeps the previous board.
- Playwright: `/leaderboard` at 400 and 1280 px with seeded data; flag off shows the placeholder.
- Research notes: ranking algorithms for small samples, leaderboard architecture on D1, anti-cheat and sybil resistance. ADR: ranking formula and wash-tail rules. CURRICULUM rows 13.10.09, 13.10.10, 13.10.18, 13.14.28, 13.14.29, 13.14.31 filled.
