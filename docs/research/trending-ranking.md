# Trending and popular ranking

Written 2026-12-04 by the discussions workstream. Used by [ADR 0016](../adr/0016-discussions-post-model-trending-images.md).

## The problem

"Trending" and "Popular" tabs reward posts people actually care about, and must not be bought with a few fresh wallets (a new account is free to make) or by one person tapping the same post. They also have to be cheap: a D1 query per page view would burn the free read budget.

## How known systems rank

- **Hacker News**: `(points − 1) / (age_hours + 2)^1.8`. Simple, and old posts fall fast.
- **Reddit "hot"**: log of votes plus a time term. Votes beyond the first few matter less.
- **Wilson score** (best-of-N on up/down votes): good for quality, not time.
- Lesson common to all: a gravity exponent on age is what makes "new" able to beat "old".

## What we use

```
score = (Σ reaction weight + 2 × distinct repliers + 3 × distinct reposters) / (age_hours + 2) ^ gravity
```

- Reaction weights: fire and mind_blown 1.5, others 1 (`REACTION_WEIGHT`).
- A reply or repost is a bigger signal than a tap, and counts once per account.
- Gravity 1.5 over a 48 hour window for **Trending**; gravity 0.5 over 7 days for **Popular** (older posts last longer).
- One vote per account per post: reactions are already one per wallet, repliers and reposters are counted as distinct wallets.

## Anti-gaming rules (all in `computeTrending`)

1. Only accounts older than 1 hour count (joined with `players.created_at`).
2. The author's own reaction, reply or repost never counts.
3. Authors with a held or removed post in the last 7 days are left out, and their engagement doesn't count for others.
4. Held, deleted and removed posts never rank.

None of this stops a patient attacker with many aged wallets. It stops the cheap attacks (one tab, one wallet, a burst of new accounts). Moderation's reports and the removed-post rule are the second line.

## Cost design

A cron job every 5 minutes (Trending) and hourly at minute 30 (Popular) scores about 400 candidate posts, reads engagement in chunked batches (about 2 reads per 45 posts per signal), and rewrites that kind's rows in `post_trending` (top 100 per scope) in one batch. The tab then reads 100 rows with no scoring. 288 runs a day × (a few dozen row reads) is far inside 5M reads.

The score depends only on the data and the tick time, so a re-run for the same tick writes identical rows (tested). That makes the job safe to run twice, as AGENTS.md requires.

## Sources (read 2026-12-04)

- How Hacker News ranking works: https://medium.com/hacking-and-gonzo/how-hacker-news-ranking-algorithm-works-1d9b0cf2c08d
- Reddit ranking (archived source): https://github.com/reddit-archive/reddit/blob/master/r2/r2/lib/db/_sorts.pyx
- Evan Miller, "How Not To Sort By Average Rating" (Wilson score): https://www.evanmiller.org/how-not-to-sort-by-average-rating.html
- Cloudflare Workers cron triggers: https://developers.cloudflare.com/workers/configuration/cron-triggers/
