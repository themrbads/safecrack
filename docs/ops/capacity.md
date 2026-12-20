# Capacity: how many players the free tier holds

**Read this first:** every number below is an **estimate** worked out from the code and the free limits. No load run against a real Worker has happened yet (see "How to measure"). Treat it as a planning range, not a promise.

## Free limits (AGENTS.md)

| Resource | Free per day | Alert at 70% | Shedding starts at 85% |
|---|---|---|---|
| Worker requests | 100,000 | 70,000 | 85,000 |
| D1 rows read | 5,000,000 | 3.5M | 4.25M |
| D1 rows written (index rows count too) | 100,000 | 70,000 | 85,000 |
| Durable Object requests (a WebSocket message counts 1 in 20) | 100,000 | 70,000 | 85,000 |
| Queue operations | 10,000 | 7,000 | 8,500 |

Shedding order, from `workers/platform/src/observability/quota.ts`: 85% trending and leaderboard jobs. 90% and 95% are reported as levels 3 and 4, but presence and polling are not wired to the meter yet, so nothing more is paused. The highest of the five percentages decides.

## What one active player costs (estimate)

A "daily active player" is one person with about 1.5 sessions of about 10 minutes in the foreground.

| What | Per player per day | Where it comes from |
|---|---|---|
| App load | ~15 requests per session | `run_worker_first: ["/api/*", "/play/*"]` sends the page and every file under `/play/` through the Worker, not free static serving |
| Vault state, live sockets on | ~20 per session | one socket (1 Worker request, 1 DO request), then a `/game/state` poll every 30 s (`LIVE_POLL_MS`) |
| Vault state, sockets off or dropped | ~150 per session | poll every 4 s (`POLL_MS`) |
| Other reads (inbox 60 s, profile, leaderboard, chat) | ~25 per session | `refetchInterval` values in `app/src` |
| Actions (ticket prepare and relay, posts, follows) | ~10 per session | |
| **Requests per day, sockets on** | **~100** (1.5 x (15 + 20 + 25 + 10)) | |
| **Requests per day, polling only** | **~300** | |
| D1 rows written | ~60 | tickets, entries, events, stats, notifications, sessions; index rows counted |
| D1 rows read | ~500 | boards and state are cached; profile and discussion reads dominate |
| DO requests | ~10 | socket connects, snapshots, a few client messages |
| Queue operations | ~6 | one message per relayed ticket batch, 3 operations each (write, read, delete) |

## Fixed cost before any player shows up

| Source | Per day |
|---|---|
| Minute cron | 1,440 requests |
| Event queue consumer runs | ~1,440 requests, ~4,300 queue operations |
| Health sampler and job results (ADR 0035) | ~4,100 D1 writes, ~3 subrequests per tick |
| Uptime probes and the status page | ~100 requests |
| Minute cron, D1 rows read | ~0.5M (simulated at 1,570 rounds, no visitors, chain RPC off) |

On 20 December 2026 Cloudflare warned that D1 reads had reached 94% of the day's 5M. The same simulation put the cron alone at ~3.1M a day, and ~1.8M with half the rounds: several queries walked every settled round (or its chat room) on each run, and a round is added every 15 minutes. Cloudflare's own figures (`wrangler d1 insights safecrack --sort-by=reads`) added the chat room lookup, the biggest single reader, which the simulation had no rooms to show. Staging spends from the same 5M, at least 1.5M of it that day. Migration 0042 and the query changes next to it stopped that. `workers/platform/test/read-cost.test.ts` fails if one of them starts to read the whole history again. Check a new cron query with `EXPLAIN QUERY PLAN` and its `meta.rows_read`: an index in the plan is not enough, because `state = 1` matches nearly every round.

## How many players fit

Players = (limit x level - fixed cost) / cost per player.

| Limit that binds | Sockets on | Polling only |
|---|---|---|
| Requests, to 85% | (85,000 - 3,000) / 100 = **~820** | (85,000 - 3,000) / 300 = **~270** |
| D1 writes, to 85% | (85,000 - 4,100) / 60 = **~1,350** | same |
| Queue operations, to 85% | (8,500 - 4,300) / 6 = **~700** | same |
| D1 reads, DO requests | 5,000+ and 8,000+, far away | same |

**So: about 700 to 800 daily players with live sockets before shedding starts, about 270 if every client polls.** Requests and queue operations bind first. The 70% alert arrives at roughly 580 and 220 players. Past that the game stays up but boards and trending stop updating, and clients poll less often.

Cheapest wins if growth beats this, in order: (1) keep sockets working (a 3x saving), (2) stop sending `/play/assets/*` through the Worker with a negated `run_worker_first` pattern (about 10 requests per session; check the current wrangler docs for the exact syntax and test on staging first), (3) batch queue messages, (4) a longer `LIVE_POLL_MS`. None of these is built; they are options.

## How to measure (replace the estimates)

1. Local (counts nothing against the quota): `wt run npx wrangler dev` in `workers/platform` with `--test-scheduled`, then `node scripts/load-run.mjs all --run`. This gives latency and error rates, and the cron tick wall time. It cannot give CPU time or quota use.
2. Staging, capped at 5% of each daily quota, counted before the run:
   ```
   export LOAD_TARGET=https://safecrack-staging.<account>.workers.dev
   node scripts/load-run.mjs all --target $LOAD_TARGET           # dry run: prints the plan and its cost
   node scripts/load-run.mjs sockets --target $LOAD_TARGET --run --used-requests <dashboard figure>
   ```
   Staging sockets go in at 25 a minute (the Worker allows 30 per IP per minute), so 200 sockets take about 8 minutes.
3. Read the real cost from Cloudflare (Workers & Pages > Metrics, D1 > Metrics) or the quota meter (`/api/v1/admin/ops`), divide by what the run simulated, and write the result in the table below.

CPU against the 10 ms limit: read it from the Workers dashboard (CPU time p99) during the staging run; a script outside Cloudflare cannot see it. Subrequests per cron tick are bounded by `lib/cron-budget.ts` and tested in `workers/platform/test/jobs.test.ts`.

## Measured so far

| Run | Date | Result |
|---|---|---|
| Local load run | not run | The local Worker needs secrets (`.dev.vars`) and a built `app/dist`; agents do not handle secrets. Run it with Heris's setup. |
| Staging run | not run | Needs Heris's staging token and the dashboard figures. |

The restore drill, which is measured, is in [drills/](drills/).
