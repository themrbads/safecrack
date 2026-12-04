# 0011. Leaderboard ranking formula and wash-tail rules

- Status: accepted (2026-12-04)
- Decides: roadmap 5.4 (leaderboards); TRACKER rows F5.4.01 to F5.4.09
- Deciders: leaderboards workstream
- Research: `docs/research/ranking-small-samples.md`, `leaderboard-architecture-d1.md`, `anti-cheat-sybil.md`; chain-v2's wash-tail threat model in `program-security-checklist.md`

## Context

Players should trust the boards: one lucky ticket must not top them, and a second wallet tailing the first must not take a second spot or make its owner look like a popular poster. Everything must fit the Workers free plan. Boards never pay anyone.

## Decision

### Ranking

1. **Accuracy** (default board) = Wilson score lower bound at 95% (`wilsonLowerBound` in `packages/shared/src/stats.ts`) over the period's settled calls.
2. **Minimum 20 calls (4 tickets) in the period** to appear on any board, all metrics.
3. **A vault counts only with 3+ tickets from 2+ different wallets.** A vault one wallet fills alone proves nothing. The minimum counts every ticket in the vault, including ones whose picks aren't known yet.
4. **Other metrics:** perfect tickets, correct calls, tickets (volume), best streak (vaults in a row whose best ticket had 3+ right, runs carry across days), most improved (Wilson this period minus Wilson last period, only for players with no ticket before last period and 20+ calls in both; not on all-time), most tailed (distinct tailers whose tail matched the poster's own earlier ticket in that vault, **and who have 20+ calls themselves**, so throwaway wallets with one ticket don't inflate it).
5. **Ties:** score (rounded to 1e-12), then more tickets, then the earlier last ticket (`last_slot`), then wallet address. Rebuilds are deterministic.
6. **Periods (UTC):** day, ISO week from Monday, calendar month, all-time. A vault counts in the period holding its settle time (`rounds.closed_at`). `season:<id>` is reserved for progression's seasons.
7. **Voided vaults** don't count. One row per wallet. Top 200 stored per board and metric.

### Wash-tail rules

A tail is a ticket whose `poster` is another wallet. For each new tail pair (tailer, poster) the cron job checks:

| Rule | Link when | False-positive cost |
|---|---|---|
| `faucet_network` | Both claimed the faucet from the same network bucket (HMAC of the /24 or /48 prefix, **no day in the key**) within 7 days of each other **and** one tails the other | Two friends on one mobile carrier (CGNAT), one tailing the other in the same week. Cost: those tails stop counting for rank until an admin clears it. |
| `single_poster` | The poster has 5+ tails from the tailer **and** they are 80% or more of all the tailer's tickets | A real fan who mostly copies one player. Same cost. One original ticket no longer evades it, a fan who plays their own picks 1 in 5 times does. |

`burner_link` and the `wallet_links` table are gone: nothing wrote to them (the burner link lives in the browser), so the rule could never fire. When a server endpoint stores signed links, add the rule back with that endpoint in the same PR.

The faucet bucket is recorded only while `FEATURE_LEADERBOARDS=on` (with it off the faucet stores nothing) and buckets older than 14 days are deleted hourly. The key is a network, not a person, so the table holds the latest claim day per bucket and is pruned.

A linked pair gets a `board_flags` row. **Effect:** the tailer's tails of that poster are excluded from every board's rank (they stay in stats and on chain) and don't count for the poster's "Tailed" score. **No automatic bans:** admins (`ADMIN_WALLETS`) confirm or clear flags at `/api/v1/admin/leaderboards/flags`; clearing puts the tails back, and the days the pair played are read again so closed boards fix themselves too.

**Visible, with an appeal.** `GET .../me` lists the caller's own flags as `excludedTails` and the page says so with a form. `POST /api/v1/leaderboards/flags/:id/appeal {note}` (session, the flagged wallet only, 5 a day, note up to 280 characters) stores the note on the flag and the admin list shows it. An appeal changes nothing by itself.

The "Tailed" score also follows chain-v2's rule: a tail counts only if the poster held a ticket with the same picks in the same vault, entered no later than the tail.

### Privacy

Rows come through profiles' `getProfileCards`, so the boards say what a profile page says. A hidden wallet (`wallet_visibility = 'hidden'`) is `wallet: null`; a private profile also loses its handle, name and avatar and gets no link. The Map key (the real wallet) is never sent. The page finds your own row from `GET .../me` (the row with your rank), not by comparing wallets, so a hidden wallet still sees "You". `excludedTails` on `/me` carries only the flag id, reason, status and appeal time, never the other wallet. A server-set `isMe` on the board was rejected: it would make the board vary by session and give up the shared cache and ETag. `profiles.hide_from_boards = 1` removes the wallet's row from every board.

### Architecture

Three layers, each small:

1. **`board_daily`** has one row per wallet per settled UTC day (tickets, correct, perfect, last slot, and the day's hit-run shape: vaults, lead, trail, best) and **`board_tails`** the mirror-verified tails of that day. Only `DAY_SQL` reads `tickets`, and only for one day. `board_days` records which days were read.
2. **`board_entries`** holds the top 200 per board and metric, built from `board_daily` (wallets x days, not tickets). There is **no stored rank column**. Rank is the count of rows ahead in the order index `(scope, period_key, metric, score DESC, tickets DESC, last_slot, wallet)`, computed at read time, so one wallet moving up costs one row write, not a rewrite of everyone it passed. Page cursors are keyset and carry only `[score, tickets, skip]` (the last row's shown numbers and how many rows of that tie were served), never a wallet or slot, so a cursor says nothing a page didn't show and survives a rebuild.
3. **Cron `leaderboards` job.** It reads the indexer's change feed (`indexed_txs` by rowid) and marks only the settled day dirty. Refreshing a day cascades dirty marks to the week, month and all-time boards holding it, and only when `board_daily` changed. One rebuild per tick (the tick's 10 ms CPU is shared with the indexer), days first, then week, month, all-time. **Throttles** between two rebuilds of one board: day 5 min, week, month and all-time 15 min; open boards also refresh hourly. A board that needs a day not read yet reads one missing day per tick first (catch-up after a reindex). Changes to who is hidden (a count and sum signature of `hide_from_boards`) dirty the open boards; flag reviews and new flags dirty the days of the pair, closed ones too. Every rebuild is one `db.batch`, so a failure keeps the old board.

Reads: the body hash is the ETag, so it changes whenever privacy, flags or numbers change. The isolate cache holds only the raw rows from D1 (15 s; empty or unknown boards 60 s). Names, wallets and privacy are applied from `getProfileCards` on every request, so a privacy change shows at once in the isolate that took the save and within `PRIVACY_LAG_MS` (5 s, the card cache) elsewhere; `cache-control` is `max-age=5` to match. `/me` is limited to 30 a minute per wallet and its beyond-200 count is cached 60 s per wallet. Beyond 200 the count follows the board's tie-break (score within 1e-12, more tickets, earlier last ticket, smaller wallet). Unknown scopes and periods before launch or after today are refused before touching D1. Off unless `FEATURE_LEADERBOARDS=on` (and the app's `leaderboards` flag).

### Free-limit math (at 1,000 tickets a day, about 96 vaults, 200 active wallets)

- **Writes** (limit 100k a day): at most 4 boards x 96 settles = 384 rebuilds a day (the throttles cap it lower in bursts). Each rewrites only changed rows, about 6 wallets x 7 metrics = 42. That is about 16k `board_entries` writes, plus about 1k `board_daily` and 1k `board_meta` writes. **About 18k, under a fifth of the limit.** The old stored rank rewrote hundreds of rows on one overtake.
- **Reads** (limit 5M a day): a day refresh reads one day of tickets (about 1k tickets and 96 vaults), 96 times a day, about 0.2M. Week and month read `board_daily` (200 wallets x 7 or 30 days, at most 6k rows) 96 times each, about 0.7M. All-time reads all of `board_daily`; at 10k rows that is about 1M a day. **Total about 2M.** All-time grows with the table: past about 25k rows, keep a running total of closed days (noted, not built yet).
- **CPU:** ranking 500 wallets on all seven metrics takes 19,240 comparisons (a test pins it below 30k) and about 1.8 ms wall clock on a machine at load 23 (the same test fails above 5 ms). D1 does the adding up. A cold first run is slower; with one rebuild per tick that still fits, and the job ticks every minute. Real CPU in production is whatever Workers metrics show for the tick; check it after turning the flag on.

## Consequences

- Boards are up to a few minutes behind chain (5 to 15 minutes for the throttled ones). `computedAt` and `stale` (a change waiting more than 30 minutes) are in every answer and on the page.
- "My rank" below 200 is exact for accuracy, correct, perfect and tickets on the global board (counted from `board_daily`, hidden wallets left out, cached 60 s per wallet); for streak, improved, tailed and non-global boards it says `approx`.
- The body-hash ETag still costs a D1 read and a JSON build on a 304; what it saves is bandwidth. Cheap enough (15 s cache), and always correct.
- "By mode" boards wait for vault-modes' pool registry (every pool is classic until then). The scope string can carry it later (`global` becomes a mode filter) without a table change.
- Other workstreams reuse the link rule through `isLinkedTail(db, owner, poster)` in `leaderboards/flags.ts` (progression's XP).
- Migration 0018 is unmerged and was edited in place. It has never been applied to a shared D1 (this workstream ran no remote commands; only the local test D1 ran it), so apply it once after merge.

## Alternatives considered

Bayesian average (needs a tuned prior), Elo/Glicko (no opponent to rate against), plain average with a minimum (a hot streak just over the line still wins), automatic bans (false positives on shared networks), funding-graph clustering (extra RPC reads per wallet; later).
