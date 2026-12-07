# Dashboards as code

PostHog dashboards are created by the orchestrator from this file through the PostHog tools. If that needs a personal API key it is listed in `docs/roadmap/HUMAN-NEEDED.md`, and the admin dashboard (`/admin/analytics`, D1 only) keeps working without it. Event names are exactly those in `app/src/lib/analytics.ts` (`EVENTS`) and `docs/research/analytics-events.md`. **No event or insight uses a wallet, handle, post text or question.** Do Not Track is respected: such visitors send nothing.

Owner of every insight: analytics-data until handed over.

## New events (this workstream)

| Event | Fired when | Properties (all of them) |
|---|---|---|
| `community_joined` | a player joins or asks to join a community | `join_mode` (open, request, invite), `from` (discover, link, invite) |
| `community_post_created` | a post or reply is published in a community | `kind` (post, reply), `has_media` (true, false) |
| `tournament_joined` | a player enters a tournament | `format` (short id of the format) |
| `assistant_asked` | a question is sent to the assistant | `bucket` (one of `QUESTION_BUCKETS`: my_stats, round, rules, onboarding, market, community, other) |
| `ai_answer_rated` | thumbs up or down on an answer | `rating` (up, down), `bucket` |

`track()` keeps only these properties for these events and drops the rest (`allowedProps` in `packages/shared/src/analytics.ts`, tested).

## Funnels

| Insight | Steps (in order) | Window | Breakdown |
|---|---|---|---|
| Main funnel | `landing_viewed` → `practice_started` → `wallet_connected` → `ticket_built` → `ticket_confirmed` | 7 days | none |
| Practice to play | `practice_started` → `practice_completed` → `wallet_connected` → `ticket_confirmed` | 7 days | none |
| Ticket conversion | `ticket_built` → `ticket_submitted` → `ticket_confirmed` | 1 hour | `ticket_failed.reason` as the drop-out |
| Repeat play | `ticket_confirmed` → `ticket_confirmed` (a later day) | 14 days | none |
| Share to tail | `share_clicked` → `ticket_tailed` | 7 days | none |
| Community | `community_joined` → `community_post_created` | 7 days | `community_joined.join_mode` |
| Assistant | `assistant_asked` → `ai_answer_rated` | 1 hour | `assistant_asked.bucket` |

## Retention and trends

| Insight | Definition |
|---|---|
| Retention | first-time `ticket_confirmed`, returning `ticket_confirmed`, weekly, 8 periods |
| DAU, WAU, MAU | unique persons with `ticket_confirmed` per day, week, month (`person_profiles: identified_only`, identified by wallet address in PostHog only; the address is never an event property) |
| Insights usage | trend of `insights_viewed`, `insights_searched`, `export_clicked` |
| Assistant use | trend of `assistant_asked` broken down by `bucket`; share of `ai_answer_rated` with `rating = down` |

## Server-truth dashboard (no PostHog needed)

`/admin/analytics` (admins only, flag `analytics_admin` in PostHog and `FEATURE_ANALYTICS` on the Worker) reads `analytics_daily` only:

| Panel | Source rows | Definition |
|---|---|---|
| Players | `dau`, `wau`, `mau`, `new_players`, `returning_players`, `tickets`, `players_by_mode`, `vaults_by_size` | ADR 0027, decision 2 |
| Retention | `cohort_size`, `ret_dN`, `ret_dN_base`, `churn_*` | cohorts by first-ticket week; D1, D7, D30; 14-day churn |
| Funnel | `fn_*` | sign-in week to first ticket to second day to three days |
| Crowd | `crowd_*` | YES share, consensus share, majority accuracy, vaults with 5 or more tickets only |
| Community and tournaments | `community_joins`, `community_posts`, `public_posts` | public communities named only with 5 or more players that day |
| AI health | `ai_budget`, `ai_usage_user`, `ai_*` counters, `analytics_eval_runs` | neurons per bucket against its cap, cache and fallback rate, thumbs, last eval |

The PostHog feature flags `analytics_admin` and `how_it_works` start off.
