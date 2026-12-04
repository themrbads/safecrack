# Ranking players fairly when some have only played a few times

Written 2026-12-04 by workstream leaderboards. Code: `workers/platform/src/leaderboards/ranking.ts`, `packages/shared/src/stats.ts` (`wilsonLowerBound`). Decision: `docs/adr/0011-leaderboard-ranking-and-wash-tails.md`.

## The problem

A Safecrack ticket is five YES/NO calls. A player who bought one ticket and got 5 of 5 right has 100% accuracy. A player with 80 of 100 has 80%. If the board sorts by plain accuracy, one lucky ticket tops it every day, and the board rewards luck. If it sorts by the number of correct calls, whoever plays the most wins, however badly. Neither is what players mean by "the best".

## Options

| Method | How it works | Fit for us |
|---|---|---|
| Plain average (correct / calls) | The share of calls right | Wrong for small samples: 1 of 1 beats 99 of 100. |
| Net or raw count (correct calls) | Sum | Rewards volume, not skill. Kept as its own "Correct" board. |
| Minimum sample only | Hide anyone under N calls, then sort by average | Simple and easy to explain, but whoever is just over N with a hot streak still wins. |
| **Wilson score lower bound** (chosen, with a minimum) | The lowest true accuracy we are 95% sure of, given the calls seen | Small samples get pulled down, big ones stay close to their average. One formula, no tuning, no history needed. |
| Bayesian average | Mix the player's record with the global average, weighted by how much they played | Works well, but needs a prior (the global rate and a weight) that has to be picked and then explained. |
| Elo / Glicko / TrueSkill | Rating moves after each "match" against an opponent | Made for head-to-head games. A Safecrack call is against the market, not a player, so there's no opponent to rate against. Glicko's "rating deviation" is the same idea as Wilson's interval, in a heavier form. |

## How the Wilson bound works

With `p` = correct / calls, `n` = calls and `z` = 1.96 (95% confidence):

```
lower = ( p + z²/2n − z·√( p(1−p)/n + z²/4n² ) ) / ( 1 + z²/n )
```

The centre moves `p` a little toward 50%, and the `√…/n` term is the margin of error, which shrinks as `n` grows. Examples:

| Record | Plain | Wilson lower bound |
|---|---|---|
| 5 of 5 | 100% | 57% |
| 20 of 20 | 100% | 84% |
| 80 of 100 | 80% | 71% |
| 34 of 40 | 85% | 71% |

So 5 of 5 ranks below 80 of 100 (the brief's test), but 20 of 20 still beats 80 of 100. Twenty straight right calls is strong evidence.

## What we chose, and why also a minimum

- **Default sort: Wilson lower bound, with at least 20 calls (4 tickets) in the period to appear.** Wilson alone would still list a 3-call player low on the board. The minimum keeps the board for people who actually played, and gives newcomers a clear goal ("4 tickets put you on the board").
- **Ties** (rare with Wilson, common on the count boards): more tickets first, then whoever reached the score first (earlier last ticket), then the wallet address, so two rebuilds always give the same order.
- **Other boards:** perfect tickets, correct calls, tickets, best streak (vaults in a row with 3+ right, the same "hit" rule as profiles), most improved (Wilson this period minus Wilson last period, for players who started no earlier than last period), and most tailed (distinct players who tailed your own calls; see the anti-cheat note). The same 20-call minimum applies to all of them.
- **What the page shows:** the plain percentage and "34/40 calls right", because people understand those. The text under the page title says why a lucky ticket can't top the board.

## Limits

Wilson treats every call as an independent coin flip. Safecrack calls in one vault are related (SOL and BTC often move together), so the true uncertainty is a bit bigger than Wilson says. That makes the bound a little optimistic for everyone alike, which is fine for an order. It is not fine for payouts, and rankings never pay anyone.

## Sources (read 2026-12-04)

- Evan Miller, "How Not To Sort By Average Rating" (2009): https://www.evanmiller.org/how-not-to-sort-by-average-rating.html
- E. B. Wilson, "Probable inference, the law of succession, and statistical inference", JASA 22 (1927): https://doi.org/10.1080/01621459.1927.10502953
- Agresti & Coull, "Approximate is better than 'exact' for interval estimation of binomial proportions" (1998): https://doi.org/10.1080/00031305.1998.10480550
- Mark Glickman, the Glicko system: http://www.glicko.net/glicko.html
