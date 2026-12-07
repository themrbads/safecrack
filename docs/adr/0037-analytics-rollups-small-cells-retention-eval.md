# 0037. Analytics: rollup design, small-cell rule, retention definition, eval rules

- Status: accepted (2026-12-06)
- Decides: roadmap Parts 7.5, 10.5 and Project 12 (tracker rows F7.5.*, F10.5.13 to 14, P12.*)
- Deciders: analytics-data workstream, under ADR 0001 (free tiers only) and ADR 0002 (D1 read model, chain owns money)
- Research: [funnels-retention-cohorts](../research/funnels-retention-cohorts.md), [ai-evaluation-hallucination](../research/ai-evaluation-hallucination.md), [ai-security-data-privacy](../research/ai-security-data-privacy.md), [analytics-events](../research/analytics-events.md)

## Context

Safecrack needs numbers the team can act on (who plays, who comes back, where sign-ups fall away, is the crowd right, is the assistant healthy) without exposing players and without breaking the free limits (10 ms CPU a request, 50 D1 and outside calls a cron tick, 5M D1 reads and 100k writes a day). PostHog (free, 1M events a month) answers the client side. The Worker has to answer the questions only the server tables can.

## Decision

### 1. One rollup table, filled by one hourly job
- `analytics_daily(day, metric, dim, value)`, primary key `(day, metric, dim)`. The metric list is `DAILY_METRICS` and `SLOW_METRICS` in `packages/shared/src/analytics.ts`. A zero is never stored (a missing row reads as 0).
- Two helper tables hold what cross-day questions need: `analytics_player_days(wallet, day)` and `analytics_players(wallet, first_day, last_day)`. They are copies of what `tickets` already holds, are never served, and exist so WAU, MAU, new vs returning, retention and churn don't rescan `tickets`.
- The job `analytics` (`workers/platform/src/analytics/`) runs on minute 23 of every hour, plus catch-up ticks at minute % 10 = 3 only while the state table says work is left. A tick does at most three things, in order:
  1. **ingest**: one keyset page (`entry_at`, `address`) of `tickets`, 300 rows, into the two helper tables with `INSERT OR IGNORE` and a min/max upsert;
  2. **daily**: once ingest has caught up, recompute the last 3 UTC days (late entries land there) and freeze older days one 14-day chunk per tick until history is filled;
  3. **slow**: once a UTC day, rewrite the cohort, retention, funnel and churn rows.
- **Call cap:** no outside requests, at most **6 D1 calls a tick** (a batch is one); measured worst case 5 (state read, ingest select, ingest write, daily select batch, daily write batch). The cap is stated in `jobs.ts` and enforced inside `rollup.ts` (`MAX_CALLS`), and a test counts calls independently.
- **Idempotent and resumable.** Values are computed from source rows, never incremented. Only changed rows are written. The cursor moves in the same D1 batch as the rows it covers, so a failed batch leaves the cursor where it was and the next tick retries the same page. Once a day (after 02:00 UTC) the ingest cursor goes back two days, so entries the indexer filled in late are seen; the inserts are no-ops for what was already counted.
- **Rebuild = clear and replay.** `POST /api/v1/admin/analytics/rebuild` deletes the rollup tables (not the assistant's counters) and the job refills them. A test proves rebuild equals incremental.
- Cost at today's volume: a few hundred `analytics_daily` rows a day, and about 5 D1 calls an hour. The one new index (`tickets_by_entry_at`) adds one index write per ticket the indexer stores.

### 2. Retention, churn and funnel definitions
- A **player** is a wallet that has a ticket (`tickets.owner`, `entry_at` not null). Day boundaries are UTC. A **first ticket** is the earliest `entry_at` for that wallet. A **cohort** is the Monday (UTC) of the week of the first ticket.
- **Day N retention** (D1, D7, D30) is the share of a cohort with a ticket on exactly day first + N ("classic" retention, not "on or after"). A player counts in the base only once day first + N is over (before today UTC), so a young cohort never shows a falsely low D30. The table stores `ret_dN` and `ret_dN_base`; the dashboard divides.
- **Churn:** a player is churned when their last ticket was 14 or more days ago, active otherwise (`CHURN_DAYS`). Stored for today only; history is not kept (a rebuild must equal the incremental result).
- **Server funnel** by sign-in week (`players.created_at`): signed in, first ticket, played on a second day, played on three days or more. The client funnel (landing, practice, wallet, first ticket, repeat) lives in PostHog and is documented in `docs/analytics/dashboards.md`.
- **WAU and MAU** are rolling distinct players over 7 and 30 days ending that day.

### 3. Small cells
- Any breakdown (by mode, by community, by cohort week) with **fewer than 5 players** is merged into `other` before it is written. If `other` itself holds fewer than 5 players it is dropped, so it can't single anyone out either. Totals without a breakdown are not cells.
- A private, archived or removed community is **never named**: its numbers go into `other` only. A vault with fewer than 5 tickets is left out of crowd sentiment, in line with the insights rule.
- The merged cell counts players per cell and adds them, so a player present in two merged cells counts twice. That only makes `other` look slightly bigger than it is, never smaller.
- A unit test covers 4 players (merged), 5 (kept), and a merged group under 5 (dropped).

### 4. Nothing identifies a player
- The admin API returns aggregates only: no wallet, handle or post text in any response (a test searches every panel's JSON for the fixture wallets). Because it never shows a wallet, it never needs `getProfileCards`, and a hidden wallet is only ever one of the numbers in a total.
- New PostHog events (`community_joined`, `community_post_created`, `tournament_joined`, `assistant_asked`, `ai_answer_rated`) send only the properties listed in `ANALYTICS_EVENT_PROPS`. `track()` drops anything else for these events. A test checks no allowed key looks like a wallet, handle, text or question. Do Not Track is respected as before (`doNotTrack()` in `app/src/lib/analytics.ts`).
- The assistant's questions and answers are not stored by analytics. `assistant_asked` carries a bucket of question type, nothing else.
- **Public "Safecrack by the numbers" card on `/insights`: not built.** It needs the privacy checks of `profile-privacy-public-chains.md` and orchestrator sign-off. The admin dashboard stands on its own; the card stays a follow-up.

### 5. Access
- `/api/v1/admin/analytics/*` answers 404 when `FEATURE_ANALYTICS` is not `"on"`, and 404 to everyone who is not signed in as a wallet in `ADMIN_WALLETS` (anonymous and non-admin alike), so the route says nothing about whether it exists. Panels are read with one D1 call each and remembered 5 minutes per isolate.

### 6. AI health and the evaluation harness
- **Neurons per bucket** come from the assistant's `ai_budget` (read-only). **Cache hit rate, fallback rate and thumbs** are counters the assistant reports through `countAi(env, name)` (`analytics/ai.ts`, one D1 write per answer, about 2,000 a day at the assistant's own caps). Until it reports, the panel says so. If the assistant's tables are missing, the panel answers `available: false` rather than failing.
- **Eval runs** are made by hand: `scripts/ai-eval.mjs` reads `evals/*.json`, runs on staging with one test wallet, and prints a pass table. It never runs in CI or cron. Rules the script enforces:
  - at most **100 questions** a run;
  - **refuses to start** when the day's neuron budget is over **70%**, and stops mid-run if it passes 70%;
  - the questions count against the same ledger as everyone's;
  - cases in the groups **hidden-wallet, injection and prediction-refusal must pass 100%**; any failure in them fails the run;
  - the **regression rule**: a model or prompt change must not lower the grounded-number or tool-choice rate against the last good run (`--baseline docs/analytics/ai-eval-baseline.json`, written with `--write-baseline` after a run Heris accepts, and described in `docs/analytics/ai-eval-results.md`);
  - results go into that file by hand (date, model, pass rate per group, failures); `POST /api/v1/admin/analytics/eval-runs` stores counts only (no questions or answers) for the panel.
- LLM-as-judge is not used: every check is a rule on the structured answer and the tool calls, so a run is repeatable.

## Consequences
- Two more indexes and four small tables; all derived and rebuildable.
- Day-level retention needs a day to pass before D1 shows for a cohort, and small devnet cohorts show as `other` for a while. That is the price of not exposing individuals.
- Tournament entries have no source table yet; the panel shows an empty state until a tournaments workstream adds one and a collector is added to `buildDailyRows`.
- Chat message counts are not in D1 (they live in the ChatRoom Durable Object), so "messages per community" is not part of the rollup.

## Alternatives considered
- **Compute from `tickets` on every request:** simple, but scans grow with the game and the free D1 read limit goes first.
- **PostHog only:** no server truth (money and results come from the chain), and a personal API key would be needed to read it back.
- **Queue every event into the rollup:** more moving parts and 10k queue ops a day, for numbers that are fine an hour late.
- **Increment counters on each ticket:** breaks the "rebuild equals incremental" rule and double-counts on a replayed event.
