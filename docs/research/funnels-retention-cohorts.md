# Funnels, retention and cohorts: how we read who plays and who comes back

Written 2026-12-06 by workstream analytics-data. Code: `workers/platform/src/analytics/` (`rollup.ts` is the job, `read.ts` the dashboard reads, `cells.ts` the small-cell rule), shared names in `packages/shared/src/analytics.ts`, client events in `app/src/lib/analytics.ts`. Decision: [ADR 0037](../adr/0037-analytics-rollups-small-cells-retention-eval.md). Event list: [analytics-events](analytics-events.md). Dashboards as code: `docs/analytics/dashboards.md`. Rows: L13.11.04 to 10, 16 to 24.

## The problem

A game with a few hundred players can lie to its owner in three ways:

- Big total, no loyalty: 1,000 people try it once and 20 come back.
- A good day that was a one-off: a post went viral, nobody stayed.
- A funnel that leaks in one step and nobody knows which.

Three tools answer these: a **funnel** (where do people drop out of a path), **retention** (do people come back) and **cohorts** (people grouped by when they started, so a change in the game can be judged by who started after it).

## Funnels

A funnel is an ordered list of steps. Each step is a count of people who did that step after doing the one before. The ratio between two steps is the conversion.

Our main client funnel (PostHog, from `analytics-events.md`):

| Step | Event |
|---|---|
| Saw the page | `landing_viewed` |
| Tried a free round | `practice_started`, `practice_completed` |
| Connected a wallet | `wallet_connected` |
| Built and sent a first ticket | `ticket_built`, `ticket_submitted`, `ticket_confirmed` |
| Came back | a second `ticket_submitted` on a later day |

PostHog funnels count people ("persons"), within a time window you pick, and the steps must happen in order. They are computed on PostHog's side, from events sent by the browser. Two limits to know:

- Ad blockers and Do Not Track hide some players, so client funnels undercount. We respect Do Not Track on purpose (`doNotTrack()` in `analytics.ts`).
- A funnel from the browser cannot see what the chain did. The numbers about tickets that really landed come from our own tables.

So there is a **server funnel** too, by sign-in week, from D1: signed in, first ticket, played on a second day, played on three days or more. It is the part of the funnel the browser can't fake or lose. The two meet at "first ticket": the PostHog `ticket_confirmed` count should be close to the server's `fn_first_ticket` count, and a gap is itself a finding (blocked analytics, or confirmations that never landed).

## Retention

Retention asks: of the people who started in some period, how many did the thing again N days later?

- **Day N retention** (what we use): the share with a ticket on exactly day first + N. D1 is "came back the next day", D7 "a week later", D30 "a month later".
- **Rolling or "on or after"** retention counts anyone active on day N or later. It is always higher and hides churn, so we don't use it for the headline.
- **Matured only.** A player who started 3 days ago can't have a D7 yet. If they were counted as "not retained" the newest cohort would always look bad. We store a count and a **base** (players old enough to be measured) and divide, so a young cohort shows a small base and its D7 is blank until it ages.

For a game with a 15-minute round, D1 is the number to watch first. A simple prediction game rarely holds half of its new players for a week; a D1 near 20% and a D7 near 5% is normal for casual games. We don't have a benchmark for crypto games on devnet, so we track our own trend rather than compare.

## Cohorts

A cohort is a group of players who share a start. We group by the **Monday of the week of their first ticket**. Weekly cohorts smooth out the day-of-week effect (more players on weekends) and give a bigger group than daily ones. The cohort table is read down the rows: if the newest week keeps more players than the one before after the same number of days, the change we shipped in between probably helped.

## Churn

Churn is the opposite of retention for people who were already playing. We call a player **churned** when their last ticket was 14 or more days ago. Why 14: a vault runs every 15 minutes, so a player who is still interested rarely goes two weeks without one. It is stored for today only; a rebuild must give the same table.

## Active users

- **DAU**: distinct players with a ticket that UTC day.
- **WAU, MAU**: distinct players over the last 7 and 30 days, ending that day. A player who plays every day counts once in each.
- **Stickiness** is DAU divided by MAU. 20% means the average monthly player shows up 6 days a month.
- **New vs returning** splits DAU by whether it was their first ticket.

## Small groups and privacy

With 40 players, a cohort of 2 shows what two people did. The rule (ADR 0037): any breakdown with fewer than 5 players is merged into `other`, and `other` is dropped when it still has fewer than 5. The usual name for this is **k-anonymity** with k = 5: nobody is alone in their cell. It does not make the data anonymous in the legal sense (a motivated person with outside knowledge could still narrow it down), which is why the dashboard is admin-only and the totals never break out a person. The same rule drives what we put in PostHog: buckets and counts, never a wallet, handle, post text or question.

## Where the numbers come from, and the free limits

| Question | Source | Cost |
|---|---|---|
| DAU, WAU, MAU, new vs returning | `tickets` through `analytics_player_days` | one index scan page an hour |
| Retention, cohorts, churn | `analytics_players` and `analytics_player_days` | one batch a day |
| Server funnel | `players` joined to `analytics_players` | one batch a day |
| Crowd sentiment | `round_crowd` (insights) | folded into the daily pass |
| Community joins and posts | `community_members`, `posts` | folded into the daily pass |
| Client funnels, session replay | PostHog | free: 1M events and 5k replays a month |

A dashboard panel is one D1 read of `analytics_daily` (a few hundred rows), remembered for 5 minutes in the Worker, so opening it never scans a big table.

## How this fits Safecrack

- The rollup is derived data. The chain owns money and results; `analytics_daily` can be deleted and rebuilt.
- Every number on the admin dashboard has a plain definition in this note, so a number can be argued with.
- Future work: tournament entries (no table yet), a public "by the numbers" card (needs privacy sign-off), and PostHog dashboards created from `docs/analytics/dashboards.md`.

## Sources (read 2026-12-06)

- PostHog docs: funnels, retention, cohorts, feature flags. https://posthog.com/docs/product-analytics
- PostHog free plan limits. https://posthog.com/pricing
- Sweeney, "k-Anonymity: a model for protecting privacy", 2002 (the small-cell rule).
- Cloudflare D1 limits and pricing. https://developers.cloudflare.com/d1/platform/limits/
