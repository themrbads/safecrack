# Player statistics: accuracy, small samples and ranking

Written 2026-12-04 by the profiles-stats workstream. Code: `packages/shared/src/stats.ts` (the math), `workers/platform/src/profiles/` (rollup, summary, routes).

## The problem

A player's profile should say how good they are at the calls. Two things make that harder than `correct / total`:

1. **Small samples lie.** A player with 2 of 2 right shows 100%. A player with 60 of 80 shows 75%. Ranking by the raw percentage puts the first player on top, though we know almost nothing about them.
2. **Stats must be cheap.** The Worker has 10 ms of CPU per request and D1 has 5 million reads a day. Counting tickets on every profile view would blow both. Stats must be precomputed and read as one row.

## How the numbers are made

- **Accuracy** is correct calls over calls, as a whole percent (`percent`). A Classic ticket has five calls. A call is one YES/NO pick checked against the settled result. A beginner ticket has three active calls. Voided vaults count no calls (a refund is not a win or a loss).
- **Ranking number: Wilson lower bound.** With `n` calls and `p = correct/n`, the Wilson score interval gives a range the true skill probably sits in. We rank by the low end of that range at 95% confidence (z = 1.96):

  `(p + z²/2n − z·√(p(1−p)/n + z²/4n²)) / (1 + z²/n)`

  2 of 2 gives about 34%. 60 of 80 gives about 64%. The player with more evidence wins, and a hot start can't top a board. With no calls it is 0. This is what Evan Miller's "How Not To Sort By Average Rating" recommends for the same reason.
- **Consistency** is the standard deviation of weekly accuracy. It only shows after 20 settled tickets, and weeks with fewer than 5 calls are left out, because a week of 1 call (0% or 100%) would swing it for no real reason.
- **Streak**: a vault counts as a hit when the player's best ticket in it matched at least 60% of its active calls, such as 3 of 5 in Classic or 2 of 3 in a beginner vault. Disabled calls never count towards accuracy, trends, or picking tendencies. The streak is vaults in a row, so buying five tickets in one vault doesn't inflate it.
- **Market condition (calm, normal, wild)**: compares a vault's real price move to the typical move for that asset in 5 minutes (SOL about 17 bps, BTC about 13 bps). Calm when every ratio is under 0.5, wild when any is over 2. The numbers are in `TYPICAL_MOVE_BPS` and are meant to be tuned from data.
- **Strengths and improvements** are plain rules over the totals (for example "your BTC calls are 12 points better than your SOL calls"), and only appear once a group has 10 calls, so they don't comment on noise.

## How it stays cheap and correct

- The `stats-rollup` cron job reads the indexer's change feed (`indexed_txs` rowid order), finds the vaults whose tickets or results changed, and writes one `player_stats` row per wallet (flat columns for boards, plus the full summary as JSON), plus `player_stats_daily` counters for charts. A profile read is one row.
- **Safe to run twice.** `stats_tickets` has the ticket as its primary key and the rollup inserts with a plain INSERT, so counting a ticket twice aborts that batch instead of double counting. A version guard (`stats_guard`) stops two writers from overwriting each other. The cursor is saved in the same batch as the rows it covers, so a crash resumes where it left off.
- The rollup reads mode labels only for the affected pools, from the vault registry. Unregistered pools count as Classic. The ledger keeps the disabled-leg mask so rebuilding or replaying a wallet yields the same accuracy.
- **Bounded tick.** Every five minutes the scheduled job reads at most 12 transactions and processes at most 16 source ticket rows across eight vaults. The scheduled limit leaves room for the indexer and other jobs in the shared D1 write quota, which includes index writes. The vault queue keeps unfinished older work reachable after the change feed advances. A source-row checkpoint can rewind when an earlier placeholder gets entry details. Ticket totals and the unique ledger are committed together.
- **Out-of-order facts** start a wallet refold in canonical order. A step reads at most 65 ledger rows, carries whole vaults across page boundaries, and keeps the previous published totals until the refold completes. New facts ahead of the checkpoint join the remainder. Earlier facts restart the refold. The version guard keeps an overlapping invocation from publishing stale totals.
- **Rebuild** equals incremental: `POST /api/v1/internal/profiles/rebuild` (or `scripts/rebuild-stats.mjs`) empties the stats tables and runs the same code again. Each admin request runs one work page, and the script repeats requests until the feed, ticket queue and refolds finish. Tests compare rebuilt and incremental rows and cover interrupted scans.
- **Cron budget.** The job reserves 10 D1 calls from the shared tick budget before it starts (cursor, reset, feed and queue, lookups, round metadata, tickets and prices, write, then a refold's three). A tick without room is deferred and redone on a later tick. The refold step also waits unless three calls remain.
- **Deploy note.** Existing `player_stats.totals` keep the old best score until `node scripts/rebuild-stats.mjs` is run once after deploy; new facts fold the corrected way straight away.
- The money and results always come from the chain-derived read model. Stats are a view of it; nothing here decides who is paid.

## Alternatives considered

- **Bayesian average** (shrink toward the global mean with a prior): good too, but needs a global mean that moves, and the weight of the prior is a number to tune. Wilson needs only the counts.
- **Elo or Glicko**: rate players against each other. Safecrack calls aren't head to head, so there is nothing to update against.
- **Raw percentage with a minimum number of calls**: simple, but it has a cliff (49 calls hidden, 50 shown) and still lets 50 of 50 beat 900 of 1000.
- **Aggregating over `tickets` per request**: simplest, and exactly what the free limits rule out.

## How it fits Safecrack

Profiles show raw accuracy (people understand it) and rank by Wilson (boards and "top players" lists). Leaderboards and insights read the flat `player_stats` columns through `getPlayerTotals`, never the tickets.

## Sources (read 2026-12-04)

- Wilson, "Probable inference, the law of succession, and statistical inference" (1927); Evan Miller, "How Not To Sort By Average Rating": https://www.evanmiller.org/how-not-to-sort-by-average-rating.html
- Wikipedia, Binomial proportion confidence interval (Wilson score interval): https://en.wikipedia.org/wiki/Binomial_proportion_confidence_interval
- Cloudflare D1 pricing and limits: https://developers.cloudflare.com/d1/platform/limits/
- Cloudflare Workers limits (CPU time on the free plan): https://developers.cloudflare.com/workers/platform/limits/
- Idempotent event processing (this repo): [idempotent-event-processing.md](idempotent-event-processing.md)
