# Crowd wisdom: how we measure whether the crowd is right

Written 2026-12-04 by workstream insights. Code: `workers/platform/src/insights/` (`crowd.ts` is the math, `rollup.ts` the job, `summary.ts` the record and compare). Decision: [ADR 0008](../adr/0008-insights-exports.md). Shared helpers: `packages/shared/src/stats.ts` (Wilson bound, market condition, day keys).

## The problem

Every vault asks five YES/NO calls and every ticket answers all five. That makes a good dataset on the question "is the crowd right?" The roadmap (Part 6.1 and 6.3) asks for:

- the split per call and how it moved before the lock
- how often the consensus was right
- majority against minority
- accuracy by asset and by vault type
- a player compared with the crowd

All of it has to be cheap enough for the Workers free plan.

## The idea in one paragraph

Galton (1907) found that the middle guess of 787 people at a fair matched an ox's weight to within 1%. The Condorcet jury theorem (1785) says the same about yes/no votes:

- If each voter is right more often than not, the majority is right more often than any one voter.
- If voters make their choices on their own, the majority gets more reliable as the crowd grows.

Surowiecki (2004) listed when this works:

- people disagree
- they decide on their own
- they use local knowledge
- something adds up their answers

Our vaults break the "on their own" condition on purpose. The split is public before the lock and Tail lets you copy a ticket. So we **measure** the crowd rather than assume it is wise. A short market call (does SOL end higher in 15 minutes?) is close to a coin toss, and a crowd can't beat a coin toss with knowledge it doesn't have. Expect the majority near 50% on "ends higher" calls, and better than that only where there's a pattern (volatility calls, SOL against BTC).

## What we count

The indexer keeps, per vault, `pick_counts`: 32 numbers, one per possible ticket (bit i set = YES on call i). Everything below comes from those numbers and the result. Nothing reads tickets one by one except the "before the lock" curve.

| Measure | Definition | Notes |
|---|---|---|
| **Split per call** | yes = sum of `pick_counts[m]` over masks with bit i set; no = tickets − yes | Shown as a bar. Hidden under 3 tickets in the app, so one ticket doesn't reveal a player's calls. |
| **Majority** | the side with more tickets | A **tie is no majority**. Ties are counted apart (`ties`), not split 50/50. |
| **Consensus** | the majority holds 70% or more (`CONSENSUS = 0.7`) | The roadmap's "consensus". 70% of 10 tickets is weak evidence; read it next to the call count. |
| **Majority right** | majority side = result, over calls that had a majority | Per vault (`majority_right` of `calls`) and per day. |
| **Minority right** | `calls − majority_right` | With ties left out the two always add to 100%. That's the honest way to show "majority vs minority". |
| **Crowd ticket** | a ticket made of the five majority sides; "hit" if all five were right | `crowd_wrong` = at least one majority side lost. |
| **By asset** | each call is tagged SOL, BTC or pair (SOL vs BTC) by `legAsset()` | Uses the pool's leg config, so it follows if legs change. |
| **By mode** | `modeForPool()` from `packages/shared/src/modes.ts` | Every pool is "classic" until the mode registry lands. |
| **Market** | calm / normal / wild from the larger of the SOL and BTC moves (`marketCondition()`) | Used as the "price move bucket" filter. |

### Over time, before the lock

`crowd_buckets` stores ticket counts per 2-minute bucket before the lock (bucket 2 = the last two minutes, up to bucket 30). The curve is the running total from the earliest bucket to the lock, so each point says "the split as it stood N minutes before the lock". **Shift before lock** compares the yes share of early tickets (more than 15 minutes out) with late ones (the last 15 minutes), in percentage points.

The buckets are **not** cumulative on disk. A cumulative row would have to be rewritten for every later bucket each time a ticket arrives. Per-bucket counts change one row, and the running total is a cheap sum on read. Buckets are filled once the vault is past its lock, so open vaults cost nothing.

## Small samples: the Wilson lower bound

A player with 3 of 3 calls right isn't better than one with 600 of 1,000. "Percent right" alone ranks them backwards. The **Wilson score interval** (Wilson 1927) gives a range for the true rate given n tries. Its lower end is a fair "at least this good" number that shrinks hard for small n:

    lower = (p + z²/2n − z·√(p(1−p)/n + z²/4n²)) / (1 + z²/n),  z = 1.96 for 95%

3/3 gives about 44%; 600/1000 gives about 57%. Compare returns `wilson` beside your raw rate, and the app shows the raw rate with the call count next to it. Evan Miller's "How not to sort by average rating" (2009) explains why to prefer it over the plain average and over the normal approximation, which breaks near 0% and 100%.

## Is a difference real? Significance, without overclaiming

Insights shows rates with their counts. It does not call anything "significant". Two reasons:

- With 96 vaults a day and five calls each, about 480 calls a day, a 55% majority rate is within noise for weeks. The 95% interval at n = 480 is about ±4.5 points.
- People will slice the data many ways (by asset, mode, market, day). If you test 20 slices at 5%, one comes out "significant" by luck.

If a later feature claims an edge (AI insights, a "crowd signal"), it should state n, the interval, and how many slices were looked at.

## Correlation and expected value, for the curious

- Calls in one vault are **correlated**. "SOL ends higher" and "SOL beats BTC" often move together. So five calls are not five independent tries, and "crowd ticket hit" rates can't be computed by multiplying the per-call rates.
- A crowd ticket's **expected value**: if the majority is right with probability p on each call and calls were independent, a full hit happens with p⁵ (55% gives 5%). The real number from `perfectRounds / rounds` tells you how far from independent they are.

## Sampling and the 10-vault check

The rollup test takes 10 random vaults from a generated history (seeded RNG, so a failure can be reproduced). It counts their splits directly from the `tickets` rows and checks they equal `round_crowd`. That spot check is the same idea as auditing a sample of a ledger. A full recount is possible (`resetCrowdRollup` then run the job) and a test proves rebuild = incremental.

## Alternatives we didn't build

- **"Surprisingly popular" answers** (Prelec, Seung and McCoy, Nature 2017). Ask people what they think and what they think others think, and pick the answer more popular than predicted. It beats the majority when the informed are a minority. It needs a second question per call, which is a game design change. Noted for the AI or community waves.
- **Weighting by track record** (players who are often right count more). This makes a better signal, but it mixes in profiles-stats data and invites gaming. Later, behind an ADR.
- **Logistic regression** of "majority right" on market condition and consensus strength. Worth doing once there are months of data. It doesn't need new storage: export the crowd CSV and fit it offline.

## How it fits Safecrack's limits

- One job tick touches at most 20 vaults and reads only `rounds` rows plus tickets of vaults past lock. It stays far under the shared 10 ms CPU and 50 subrequests (one D1 batch counts as one).
- Writes are recompute-and-compare (`WHERE ... IS NOT excluded...`), so a run that finds nothing new writes nothing. That's about 96 `round_crowd` rows, up to 15 bucket rows each, and a few `crowd_daily` rows a day: well under 1% of the 100k daily writes.
- The record reads `crowd_daily` (5 rows a day × 30 days), never the raw tickets.

## Sources (read 2026-12-04)

- F. Galton, "Vox Populi", *Nature* 75, 450–451 (1907). https://www.nature.com/articles/075450a0
- Condorcet jury theorem, overview: https://en.wikipedia.org/wiki/Condorcet%27s_jury_theorem
- J. Surowiecki, *The Wisdom of Crowds* (2004), the four conditions.
- E. B. Wilson, "Probable inference, the law of succession, and statistical inference", *JASA* 22 (1927).
- E. Miller, "How Not To Sort By Average Rating" (2009). https://www.evanmiller.org/how-not-to-sort-by-average-rating.html
- D. Prelec, H. S. Seung, J. McCoy, "A solution to the single-question crowd wisdom problem", *Nature* 541, 532–535 (2017). https://www.nature.com/articles/nature21054
- Cloudflare D1 limits: https://developers.cloudflare.com/d1/platform/limits/
