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
3. **Other metrics:** perfect tickets, correct calls, tickets (volume), best streak (vaults in a row whose best ticket had 3+ right, inside the period), most improved (Wilson this period minus Wilson last period, only for players with no ticket before last period and 20+ calls in both; not on all-time), most tailed (distinct unlinked tailers whose tail matched the poster's own earlier ticket in that vault).
4. **Ties:** score, then more tickets, then the earlier last ticket (who got there first), then wallet address. Rebuilds are deterministic.
5. **Periods (UTC):** day, ISO week from Monday, calendar month, all-time. A vault counts in the period holding its settle time (`rounds.closed_at`). `season:<id>` is reserved for progression's seasons.
6. **Voided vaults** don't count. One row per wallet. Top 200 stored per board and metric.

### Wash-tail rules

A tail is a ticket whose `poster` is another wallet. For each new tail pair (tailer, poster) the cron job checks:

| Rule | Link when | False-positive cost |
|---|---|---|
| `burner_link` | The two wallets are in `wallet_links` (both keys signed the link statement) | None: it's the player's own statement. |
| `faucet_network` | Both claimed the faucet from the same network bucket (HMAC of the /24 or /48 prefix plus the UTC day) **and** one tails the other | Two friends on one mobile carrier (CGNAT), one tailing the other on a day both used the faucet. Cost: the friend's tails of that poster stop counting for rank until an admin clears it. |
| `single_poster` | The tailer has 5+ tickets and every one tails this poster | A real fan who only ever copies one player. Same cost. It stops applying to new pairs once they play their own picks, but an existing flag stays until reviewed. |

A linked pair gets a `board_flags` row. **Effect:** the tailer's tails of that poster are excluded from every board's rank (they stay in stats and on chain) and don't count for the poster's "Tailed" score. **No automatic bans:** admins (`ADMIN_WALLETS`) confirm or clear flags at `/api/v1/admin/leaderboards/flags`; clearing puts the tails back from the next rebuild. A cleared pair is never flagged again for the same reason.

The "Tailed" score also follows chain-v2's rule: a tail counts only if the poster held a ticket with the same picks in the same vault, entered no later than the tail.

### Opt-out

`profiles.hide_from_boards = 1` removes the wallet's row from every public board at the next rebuild (and at read time). The page says the tickets stay public on chain.

### Architecture

The top 200 of each board is precomputed into `board_entries` by the `leaderboards` cron job (change feed on `indexed_txs`, dirty boards, at most 2 rebuilds per tick, all-time at most every 15 minutes, open boards refreshed hourly). One aggregate SQL per rebuild, changed rows only, one `db.batch` per rebuild so a failure keeps the old board. Reads: ETag/304 from `board_meta`, a 15 s isolate cache, no KV, no Cache API. Off unless `FEATURE_LEADERBOARDS=on` (and the app's `leaderboards` flag).

## Consequences

- Boards are up to a few minutes behind chain. `computedAt` and `stale` (a change waiting more than 10 minutes) are in every answer and on the page.
- Reads per rebuild grow with tickets per period. Fine up to roughly 1,000 tickets a day; past that, build week, month and all-time from per-wallet daily totals (noted in the architecture research note).
- "My rank" below 200 is exact only for accuracy, correct and tickets, and only once profiles-stats' `player_stats_daily` exists; otherwise it says `approx`.
- "By mode" boards wait for vault-modes' pool registry (every pool is classic until then). The scope string can carry it later (`global` → a mode filter) without a table change.
- Other workstreams reuse the link rule through `isLinkedTail(db, owner, poster)` in `leaderboards/flags.ts` (progression's XP).
- `wallet_links` has no writer yet: the burner link lives in the browser. Whoever adds the server endpoint (platform-core or app-foundation) should verify both signatures and insert `a < b, source = 'burner'`.

## Alternatives considered

Bayesian average (needs a tuned prior), Elo/Glicko (no opponent to rate against), plain average with a minimum (a hot streak just over the line still wins), automatic bans (false positives on shared networks), funding-graph clustering (extra RPC reads per wallet; later).
