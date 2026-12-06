# Brief: analytics-data (Wave 5)

Read `AGENTS.md`, `docs/research/analytics-events.md` and `ai-assistant.md` first. Tracker rows: workstream `analytics-data` (F7.5.01 to 13, P12.01 to 07) plus F10.5.13 and F10.5.14 (community engagement, tournament participation: the other F10.5 rows shipped in Wave 1, `app-foundation`). Roadmap Parts 7.5, 10.5, Project 12, and the learning side of Project 13.

## Goal
(1) Turn the events and tables we already have into dashboards and numbers the team can act on (funnels, retention, player and crowd analytics), without leaking players. (2) Teach the AI engineering concepts for real: working notes, an explainer with a live trace of our own assistant, and the **evaluation harness** that keeps the AI honest.

## You own
- `workers/platform/src/analytics/` (daily rollups, funnel and retention queries, admin API), `workers/platform/src/routes/analytics.ts` (plus one mount line): `/api/v1/admin/analytics/*` (admin only)
- `app/src/features/analytics/` (route `/admin/analytics` for `ADMIN_WALLETS`; a public, aggregate "Safecrack by the numbers" card on `/insights` only if privacy review passes), `app/src/features/assistant/HowItWorks.tsx` (route `/assistant/how-it-works`; coordinate with `ai-assistant`, one file)
- `scripts/ai-eval.mjs` (live eval runner: reads `evals/*.json`, runs against staging with a test wallet, prints a pass table; never part of CI), `docs/analytics/dashboards.md` (PostHog dashboards as code: insight definitions, filters, owners)
- `docs/research/` notes for 7.5 (list below), `docs/learn/` explainer text; your D1 migrations (`wt claim d1`), ADRs.
- Small additions of `track()` calls in `communities` and `tournaments` features (smallest change, named in the PR).

## Consumes
- `app-foundation`: `app/src/lib/analytics.ts` and the PostHog events already shipped. `insights`: `round_crowd`, `crowd_buckets`, `crowd_daily`. `profiles-stats`: `player_stats_daily`. `leaderboards`, `progression`, `communities` (`community_stats`), `tournaments`, `sharing-growth` (share and tail events), `notifications` (counts only).
- `ai-assistant` and `ai-market-community`: the shared `evals/*.json` files and the `ai_budget` and `ai_usage_user` tables (read-only) for the AI health panel.
- PostHog free (1M events, 5k replays a month; ADR 0001). Any PostHog dashboards are created by the orchestrator through the PostHog tools from `docs/analytics/dashboards.md`; if that needs a personal API key, list it in HUMAN-NEEDED and keep going with the D1 dashboard.

## Build
1. **Research first, written plainly (these are Heris's lessons):** `docs/research/` notes `llm-inference-basics.md` (models, tokens, neurons, inference vs training), `prompt-engineering-structured-outputs.md`, `tool-calling-function-calling.md`, `embeddings-vector-search-rag.md`, `ai-evaluation-hallucination.md`, `ai-security-data-privacy.md` (prompt injection, data leaks, what we send to a model), `funnels-retention-cohorts.md`. Each note links to the real code in this repo and to the official docs with dates. This covers F7.5.01 to 13.
2. **Server-truth metrics in D1 (P12.04 to 06, F10.5.06 to 12):** `analytics_daily(day, metric, dim, value)` filled by one job (`analyticsJob`, hourly, pages with a cursor, at most 5 subrequests and 6 D1 statements a tick of the shared 50/50 budget; state the cap in `jobs.ts` and test it). Metrics from our own tables: DAU, WAU, MAU (distinct wallets with a ticket), new vs returning, tickets per player, first-ticket time, retention by first-ticket week (D1, D7, D30), churn (no ticket in 14 days), participation per vault, crowd sentiment and consensus (from `round_crowd`), community posts, joins and messages per community, tournament entries (when tournaments exist). **Small cells are dropped**: any breakdown with fewer than 5 players is merged into "other". Rebuild from scratch equals incremental; running twice changes nothing.
3. **Client funnels in PostHog (P12.01, 02, F10.5.13, 14):** add events `community_joined`, `community_post_created`, `tournament_joined`, `assistant_asked` (properties: bucket of question type, never the text), `ai_answer_rated` (up or down). Document the funnels (landing, practice, wallet, first ticket, repeat) and retention in `dashboards.md`, with the exact event names from `analytics-events.md`. No wallets, handles, post text, questions or hidden-profile data in event properties. Respect the existing Do Not Track handling.
4. **Product dashboards (P12.07):** `/admin/analytics` reads only `analytics_daily` and a few cached summary rows (one D1 read per panel, no live scans): active players, funnel and retention tables, crowd sentiment by day, community and tournament engagement, **AI health** (neurons used per bucket per day against its cap, cache hit rate, fallback rate, thumbs, eval pass rate). Admin gate is `ADMIN_WALLETS`; the route fails closed (404) for everyone else. No per-player rows ever: aggregates only, wallets never shown.
5. **Evaluation harness (F7.5.09, 10):** `ai-assistant` lands the schema and the CI replay test; you add `scripts/ai-eval.mjs` (live runs on staging, one test wallet, respects the budget: at most 100 questions per run, refuses to run when the day's budget is over 70%), a results file `docs/analytics/ai-eval-results.md` updated by hand per run (date, model, pass rate per case group, failures), and a regression rule: a model or prompt change must not lower the grounded-number or tool-choice rate. Help both AI sessions extend their cases with real failures from `ai_answer_rated`. Mark which cases are hidden-wallet, injection and prediction-refusal; those must be 100%.
6. **"How it works" explainer (F7.5.01 to 08, 11 to 13):** page `/assistant/how-it-works` with one real, recorded trace of a question: the prompt, the tool call and arguments, the tool result, the grounded answer, neurons spent, and what would happen if a number didn't match (a toggle that shows the template fallback). Plain words, no secrets, no real player data (use the fixture player). One diagram of the pipeline: question, tools, validator, cache, budget.
7. **Flags:** `analytics_admin` and `how_it_works` (PostHog, off by default); Worker var `FEATURE_ANALYTICS` (`"off"`, served and run only when `=== "on"`; add it to both envs in `wrangler.jsonc`). The rollup job returns at once when it is off.

## Budget and abuse
- D1 writes: a few hundred `analytics_daily` rows a day; reads for the dashboard are bounded panels, cached 5 minutes in the isolate. No KV writes on the hot path.
- Privacy: aggregates only, small-cell suppression, no wallet or hidden-profile data in PostHog properties or in the admin UI, no AI prompts or answers stored. A public aggregate card needs the privacy checks from `profile-privacy-public-chains.md` and `ADR` sign-off by the orchestrator.
- The live eval runner spends neurons: it counts against the same ledger and is run by hand, never from CI or cron.

## Done when
- Rollups match direct SQL counts on a 20-player fixture (DAU, retention D1 and D7, funnel step counts); twice-run and rebuild equal; a cell of 4 players is merged; the job stays under its call caps; non-admin 404 and flag off 404; a failed rollup resumes from its cursor.
- No new PostHog event carries a wallet, handle, text or question (a test over the event list).
- **Eval:** `scripts/ai-eval.mjs` runs end to end against staging (or a documented dry run if staging AI is unavailable), and `ai-eval-results.md` has the first run. Your own question set for the harness itself: at least 10 cases (budget over 70% refuses, empty eval file, bad case schema) with expected behaviour.
- **UI (mandatory, see below).**
- Research notes (list above) and ADR (rollup design, small-cell rule, retention definition, eval rules). CURRICULUM rows L13.12.01 to 15 (with the two AI sessions) and L13.11.01 to 05 on events, funnels and retention linked.
- HUMAN-NEEDED: PostHog personal API key only if the orchestrator can't create the dashboards through the PostHog tools.

## UI (MANDATORY for every screen you add)
1. Read `docs/design/UI-STANDARDS.md` (written by the `ui-system` session) before designing; if it isn't on `main`, `wt sync` and wait.
2. Use only shared components from `app/src/components/ui` and `app/src/tokens.css`, including its chart or table pieces if it has them (otherwise add small ones there, tested, and name them in the PR). No bespoke cards or tables in `features/analytics`.
3. Playwright (`channel: "chrome"`, never `npx playwright install`) screenshots of the dashboard (each panel with data, empty and error) and the how-it-works page at **1440 px and 400 px**. Check them, fix clipping and overflow (tables scroll inside their own container at 400 px), attach the paths in the PR, don't commit images.
4. No horizontal page scroll, 44 px touch targets, charts readable without colour alone, labels and focus states.
