# Community discovery and ranking

Written 2026-12-04 by workstream communities. Code: `workers/platform/src/communities/discovery.ts`, the stats rollup in `communities/stats.ts`. Decisions go in the ADR "communities discovery and leaderboard budget". Curriculum rows L13.9.24 to 27.

## The problem

A new player needs to find a community in a few seconds: what is hot, what is big, what fits my interests, where my friends are, and a search box. On the Cloudflare free tier we can't scan tables on every view. D1 gives 5M rows read and 100k rows written a day, and Workers get 10 ms of CPU per request. So every list must come from a small precomputed set, and ranking must be cheap.

## How ranking formulas work

### Reddit "hot"

`hot = sign * log10(max(|score|, 1)) + seconds_since_epoch / 45000`

`score` is upvotes minus downvotes and the epoch is Reddit's launch in December 2005. The log means the first 10 votes count as much as the next 90. The time term is fixed when a post is made, so a post 12.5 hours (45,000 s) newer equals a 10 times higher score. Nothing decays: a post's rank changes only when votes arrive. Reddit last published this code in 2017.

### Hacker News

`score = (P - 1) / (T + 2)^G`

`P` is points, `T` is hours since posting, `G` is "gravity". Paul Graham gave 1.5 in 2008 and later write-ups use 1.8. The `-1` removes the author's own vote. The `+2` stops a brand-new post from dividing by nearly zero. Because the divisor grows with time, old items sink on their own and the list needs a recompute.

### What we take from both

- Count activity, then divide by a growing age term, so new and rising communities can beat old giants (HN).
- Damp big numbers so one huge community doesn't own the list forever (Reddit's log).
- Recompute on a timer. We can't recompute on each view, so a job does it every 15 minutes.

## Other discovery modes

- **Popular:** order by member count. Cheap and stable. Boring on purpose.
- **Recommended (content based):** compare tags. Jaccard similarity is `|A and B| / |A or B|`. A is the viewer's tags (all tags of their joined communities), B is a candidate's tags. Example: viewer has {sol, beginners, defi}, candidate has {sol, defi, nft}. Overlap 2, union 4, score 0.5.
- **Interests:** the viewer picked up to 5 tags at onboarding. Same as above, but A is those chips.
- **Social proof ("followed"):** show communities that people you follow are in. It is the strongest hint and the most expensive query (see below).
- **Search:** match a typed word against names and slugs.

## Search on D1: LIKE or FTS5?

- D1 supports the **FTS5** full-text module (and `fts5vocab`), but only "a subset of SQLite extensions". The docs don't list FTS5-specific limits.
- FTS5 builds extra hidden tables. Every community edit writes several more rows, and it counts against the 100k writes a day.
- Our table is small: at most 500 public rows are searchable. FTS5 buys ranking and word stems we don't need.
- **LIKE limits on D1:** pattern at most 50 bytes. Cap the query at 30 characters.
- **LIKE and indexes:** SQLite's `LIKE` ignores a normal index unless the column is `NOCASE`. D1 bills by **rows scanned**, not rows returned, so a slow LIKE is a cost problem. Fix: slugs and folded names are stored lowercase, and a prefix search uses a range: `slug >= ?1 AND slug < ?2` (`?2` is the prefix with its last character raised by one). That uses the index and reads only matching rows.
- Contains-search over names (`LIKE '%word%'`) is a scan of at most 500 rows. That is 500 reads per search. Fine if rate limited (30 a minute per IP) and the answer is cached for 60 s per query.

Decision: LIKE and range prefix. Revisit FTS5 only if public communities pass about 5,000.

## Our trending formula

The brief says "joins plus posts in 7 days weighted over age". Here is a concrete version.

```
raw   = 2 * joins_7d + posts_7d
age   = min(age_days, 30)            // days since the community was created
score = raw / (age + 2) ^ 0.8
```

Why each piece:

- **Joins count double.** A join is a real person choosing the place. A post can come from a few loud members.
- **7 days.** Long enough to ignore one quiet day, short enough to react.
- **Age gravity, exponent 0.8.** HN's 1.5 on hours is for items that live a day. Communities live for months, so a gentle exponent on days. It gives new communities a lift, not a free pass.
- **Cap at 30 days.** After a month the divisor stops growing. Otherwise a one-year-old community with great activity could never trend.
- **Minimum to appear:** at least 3 joins in 7 days, and at least 3 different members who posted. Stops a two-person group from topping the list.
- **Anti-gaming:** count a join only if the joiner had passed the 24 h signed-in rule. Count at most 5 posts per member per day. Private and archived communities never enter.

Worked example (exponent math rounded):

| Community | Age (days) | joins_7d | posts_7d | raw | divisor | score |
|---|---|---|---|---|---|---|
| A: new, growing fast | 3 | 40 | 30 | 110 | 5^0.8 = 3.62 | **30.4** |
| B: old, very busy | 60 (capped 30) | 100 | 400 | 600 | 32^0.8 = 16.0 | **37.5** |
| C: 10 days, quiet | 10 | 20 | 20 | 60 | 12^0.8 = 7.30 | **8.2** |
| D: new, tiny | 2 | 2 | 10 | 14 | 4^0.8 = 3.03 | not listed (under 3 joins) |

Order: B, A, C. The big busy one still wins, but the new one is close, and D is held back until it has real people. With HN's 1.5 on days, A would be 9.8 and B 3.3, so the new one would beat 100 joins and 400 posts. That felt wrong, so we use 0.8. The exponent lives in one constant and can be tuned.

## The rollup job

- Runs every 15 minutes, 96 times a day.
- Reads only communities with activity (index on `last_active_at`), pages of 50 per tick with a cursor.
- Writes `community_stats` (members, joined_7d, active_7d, posts_7d, upcoming events, top contributors) in one `db.batch` of changed rows only.
- Writes the **trending top 50 as one row** (a JSON list of ids and scores), not 50 rows. That is 1 write per tick, about 96 a day. Same for popular top 50.
- Running twice gives the same rows (idempotent), so a retry is safe.

## Cost on the D1 free tier

Free limits read on 2026-12-04: 5,000,000 rows read a day, 100,000 rows written a day, 500 MB per database, 50 queries per Worker request, 100 bound parameters per query. Limits reset at 00:00 UTC. A limit hit makes queries fail until reset.

| List | Query | Rows read per request |
|---|---|---|
| Trending, popular | 1 row (top 50 JSON), then 50 community rows by id | about 51 |
| Recommended | tags of my joined communities (at most 20 rows), candidates with those tags, limit 100 | up to about 120 |
| Interests | candidates by tag, limit 50 | up to 50 |
| Followed | reverse query, see below | up to about 2,000 |
| Search | prefix range, or scan of at most 500 rows | 5 to 500 |

Budget at 5,000 views a day, assuming most views are trending or popular: 5,000 x 100 = 500,000 reads. That is 10 percent of the free reads. Add 500 searches a day x 500 = 250,000, and 500 followed lists x 2,000 = 1,000,000. Total about 1.75M, 35 percent of the day. Fine, but followed is the one to watch.

Write side: 96 ticks x (1 trending row + 1 popular row + up to 50 changed stats rows x 2 for the index) is under 10,000 a day worst case, about 10 percent of writes. Joins: 3 writes each. 5,000 joins a day would be 15,000 writes.

Two ways to cut more: cache each list in the Workers Cache API or KV for 60 s (most views then read 0 rows), and send `Cache-Control` so the phone doesn't ask again.

### The followed query, and a limit to design for

D1 allows only **100 bound parameters** per query. "At most 200 followed wallets" would need two queries of 100 or less. Even so, each followed wallet can be in up to 20 communities, so 200 wallets can mean 4,000 membership rows read. Our design:

- Take at most 100 followed wallets (the most recently active), one query with 100 parameters.
- Join with public communities only, `GROUP BY community` with `LIMIT 20`, ordered by how many follows are in it.
- Cache the answer per viewer for 10 minutes.
- Worst case about 2,000 rows read (100 wallets x 20), and typical much less.

## Alternatives we did not take

- **Real-time trending from events.** Needs Durable Object counters per community. Runs into the 100k requests a day cap.
- **Collaborative filtering or embeddings** (Workers AI and Vectorize). Free tier exists but is an overkill at this size and uses neurons from a 10k a day budget.
- **FTS5 search.** Supported, but more writes and no benefit under 500 rows.
- **Reddit-style fixed-time hot rank.** Doesn't age. Not wanted for communities.

## How it fits Safecrack

- Every mode stays under 100 rows per request except followed (about 2,000 worst case, cached). The brief's "under 100" target holds for all others.
- `GET /discover/communities?mode=trending|popular|recommended|interests|followed|search` reads only public and not archived communities. Private never appears in any mode.
- Recommended = tag overlap (Jaccard) with up to 20 joined communities, minus the ones the viewer already joined.
- Interests = up to 5 chips from `interest_tags` on the member profile row.
- Trending uses the formula above, with a stats table that stores `joins_7d` and `posts_7d`. If we later want a more reactive list, add `joins_1d`, additively.
- Tags need an index. A `community_tags (community_id, tag)` table with an index on `tag` is better than a JSON column, because D1 bills by scanned rows.
- Tests: private and archived excluded in every mode, recommended excludes joined, trending twice gives the same list, search ignores 31+ character input, followed with 150 wallets still works.

## Sources (accessed 2026-12-04)

- Cloudflare D1 limits: https://developers.cloudflare.com/d1/platform/limits/
- Cloudflare D1 pricing (free plan, rows read and written): https://developers.cloudflare.com/d1/platform/pricing/
- Cloudflare D1 SQL statements (FTS5 listed as supported extension): https://developers.cloudflare.com/d1/sql-api/sql-statements/
- Reddit ranking and Hacker News ranking write-ups (search summary; the Medium article blocked direct fetch): https://signals.sh/blog/reddit-time-decay-12-5-hour-rule and https://medium.com/@xiaotingkuangcu/ranking-algorithms-for-contents-and-search-queries-feddd5681a5f
- Original Hacker News thread, Reddit's ranking algorithm (2008): https://news.ycombinator.com/item?id=231168
- Reddit archived open-source ranking code (formula as quoted in the above write-ups).
