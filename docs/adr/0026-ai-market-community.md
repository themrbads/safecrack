# 0026. Market briefs, community digests, search and the moderation helper

- Status: accepted (2026-12-06). Measured numbers still to add (see "Open items").
- Decides: tracker rows F7.2.01–08 (market analyst) and F7.4.01–07 (community AI)
- Deciders: ai-market-community workstream, under ADR 0001 (free platform) and ADR 0023 (AI gateway)
- Research: [llm-summaries-cached.md](../research/llm-summaries-cached.md), [vectorize-free-tier.md](../research/vectorize-free-tier.md), [ai-moderation-classifier.md](../research/ai-moderation-classifier.md)
- Code: `workers/platform/src/aimarket/`, `workers/platform/src/aicommunity/`, `workers/platform/src/routes/aisummaries.ts`, `packages/shared/src/aisummaries.ts`, `migrations/0032_ai_market_community.sql`, `evals/market.json`, `evals/community.json`

## Context

Players want a short, honest read of the market and of their communities without asking. The free Workers AI allowance (10,000 neurons a day, shared) must pay for it, a reader must never trigger a model call, and a summary must never contain a number we did not compute or a forecast.

## Decision 1: facts first, words second

`loadFacts()` computes `MarketFacts` from our own tables in one D1 batch (no AI): last price, changes over 15 minutes, 1 hour, 24 hours and 7 days, the 24 hour range, realised volatility, the vault's result and how the crowd did, and a 30 day history (CoinGecko, below). The model gets this JSON and nothing else. Nothing a user wrote reaches the market prompt.

- **Realised volatility** is the root mean square of consecutive 15 minute returns over 24 hours, in basis points, with at least 8 steps and no step over 20 minutes (a gap is an outage, not a move). The label uses the shared typical move (SOL 17 bps, BTC 13) times 1.5 (RMS of a bell-shaped spread): **calm** below half of that, **wild** above twice it, else **normal**.
- **History (F7.2.04, 08)** comes from CoinGecko's public API: one `market_chart?interval=daily` fetch per asset per UTC day, stored in `market_history`. A key is not required; if one is wanted, the free Demo key (no card) goes in the optional secret `COINGECKO_API_KEY`. A failed fetch backs off 30 minutes and the briefs simply carry no history line.

## Decision 2: template first, AI replaces it only when it can be trusted

One row per asset per vault in `market_summaries` (primary key `(asset, round)`; the first writer wins). The job writes the **template** brief at once (free, deterministic, passes its own validator). The AI text replaces it only if the budget allows **and** `validateBrief` accepts it:

- every number in the text must be in the facts (after rounding to 0, 1 or 2 decimals, sign ignored), except window numbers beside a time unit (1, 7, 15, 24, 30, 60);
- no forecast, advice or promise words (`will`, `expect`, `likely`, `target`, `buy`, `bullish`, ...), no links, no handles, no wallet-shaped strings;
- the volatility label and the closing line are **overwritten** from the facts and the fixed text "Description of the past, not a forecast." (never trusted from the model).

Model error, empty budget, bad JSON or a failed check: the template stays and the row records the attempt (3 tries, then stop).

## Decision 3: which vaults get an AI brief

There are 96 vaults a day and two assets, 192 briefs. The `market` bucket (2,000 neurons) at about 9 neurons a brief would nearly pay for all of them, but the gateway reserves worst-case figures and the number is not yet measured on staging. So the rule is, in order:

1. **big**: a 15 minute move of at least twice the typical move, or a `wild` volatility label;
2. **hourly**: the first vault of each hour;
3. everything else keeps its template.

At most **60 AI briefs a day** (about 540 neurons), big moves first and newest first, and the gateway ledger is the real stop. The cap and the rule are constants (`BIG_MOVE_TIMES`, `AI_BRIEFS_PER_DAY`) and are tuned here once the staging run gives the real neurons per brief.

## Decision 4: readers get rows

`GET /api/v1/market/brief` reads the newest row per asset (`Cache-Control: public, max-age=60`). No request ever starts a model call, a fetch or a write.

## Decision 5: jobs in the shared cron budget

`aiMarketJob` does one thing per tick: write both template rows for the newest vault without one (3 D1 calls: find work, read facts, write), or fetch one asset's daily history (1 fetch, 2 D1 calls), or upgrade one template to AI (at most 1 model call and 4 D1 calls, the gateway's reserve and settle included). Doing nothing costs one D1 call. A test counts the calls. The flag `FEATURE_AI_MARKET` (`=== "on"` only) gates the route and the job.

## Open items (fill after the first staging run)

- Measured neurons per brief, per digest and per classifier call, and the real AI briefs a day the bucket supports.
- Eval results (`evals/market.json`, `evals/community.json`): grounded numbers 100%, hidden-wallet leaks 0, spam recall at least 80%, false holds under 5%.
