# Service level objectives

What "healthy" means for Safecrack, how it is measured, and what we do when we are running out of room. Code: `workers/platform/src/observability/` (rules in `status.ts`, sampler in `sampler.ts`). Decision: [ADR 0035](../adr/0035-observability-and-reliability.md). Live numbers: the status page (`/play/status`, flag `FEATURE_STATUS`).

## The five objectives

| # | Objective | Target | Measured by | Today |
|---|---|---|---|---|
| 1 | API availability | 99.5% of minutes a month | `health_samples`: a minute is bad when the overall state is `down` (database, Solana connection or round settlement broken). Total in `health_daily`. | measured once the flag is on |
| 2 | Rounds settled on time | 99% of rounds with tickets are closed within 2 minutes of their end | `rounds.closed_at - rounds.end_ts` over 30 days (status page, `roundsOnTime30d`). Live view: `settlement` component. | measured once the flag is on |
| 3 | Ticket visible to others (realtime) | p95 under 5 s from a ticket confirming to every open vault page showing it | Load test (`tests/load/`, result in `capacity.md`) until a synthetic probe exists. Not yet in the sampler. | from the load test |
| 4 | Indexer lag | p95 under 90 s | `health_samples.indexer_lag` on the live minutes (every 5th): 0 when the newest chain transaction is already indexed, else its age. 24 h p95 on the status page. | measured once the flag is on |
| 5 | Page error rate | under 1% of sessions | PostHog: sessions with a `$exception` over all sessions (an insight Heris pins; not computed by the Worker). | from PostHog |

An "error budget" is how much failure the target allows. For #1, 0.5% of a 30-day month is about **216 bad minutes (3 hours 36 minutes)**. For #2, 1% of rounds. For #4, 5% of live samples.

## Burn alerts

Alerts fire when the budget is spent faster than it is earned, using two windows each (so a blip that is already over does not page, and a slow leak is still caught). `burnState` in `status.ts`:

| Alert | Rule | Meaning |
|---|---|---|
| Fast burn | 14.4x the budget over 1 hour **and** over the last 5 minutes | At this pace the month's budget is gone in 2 days. About 4 bad minutes in an hour. Act now. |
| Slow burn | 6x over 6 hours **and** over the last 30 minutes | Budget gone in 5 days. Look today. |

Other alerts: **overall** (3 minutes `down`, or 5 minutes `degraded`, then `ok` after 3 clear minutes) and **quota** (70% of any free daily limit, then load shedding). Each is sent once per change of state to: the in-app inbox and Web Push of every `ADMIN_WALLETS` wallet, the optional `ALERT_WEBHOOK_URL`, and (uptime workflow) a GitHub issue.

## What we do when the budget burns

1. **Under 50% used:** ship normally.
2. **50 to 100%:** no risky releases (program upgrades, migrations that touch hot tables). Fix the top cause from the incident log first.
3. **Over 100%:** release freeze except fixes for the thing that burned the budget. Write the postmortem ([template](runbooks/postmortem-template.md)) before the freeze lifts.

## What each component means

| Component | Ok | Degraded | Down |
|---|---|---|---|
| Database | answers | | does not answer (critical) |
| Solana connection | under 3 s | 3 s or more | no answer (critical) |
| Vault indexer | lag under 90 s | 90 s or more | 5 minutes or more |
| Price feeds | published under 2 min ago | 2 minutes or more (new rounds may void and refund) | 10 minutes or more, or no account |
| Round crank | ticked under 3 min ago | 3 minutes or more | 10 minutes or more, or unreachable |
| Round settlement | none overdue | a round with tickets is over 2 minutes past its end | over 10 minutes (critical) |
| Event queue | no dead letters | any unresolved dead letter | |
| Background jobs | none failing | a job failed 3 times in a row | |
| Cache, Live updates | answer | do not answer | |

`unknown` means "not measured" (for example the crank when `CRANK_STATUS_URL` is not set). It never counts as `ok` and never as a failure.

## Free-tier meter and shedding

Daily limits (resets 00:00 UTC): Worker requests 100,000; D1 rows read 5,000,000 and written 100,000; Durable Object requests 100,000; Queue operations 10,000. Usage comes from Cloudflare's GraphQL Analytics (token `CF_ANALYTICS_TOKEN`), every 15 minutes.

| Usage | Action |
|---|---|
| 70% | Alert to admins. |
| 85% | Pause trending and leaderboard jobs. |
| 90% and 95% | Levels 3 and 4 are reported on the status page and in alerts. Nothing more is paused yet: presence and app polling do not check the meter (a later change). |

Playing, buying tickets and settling are never paused. Without a token the meter reads "unknown" and nothing is shed on its own: set the Worker var `SHED_LEVEL` (0 to 4) by hand. See [quota runbook](runbooks/quota-exhausted.md).
