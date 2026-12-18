# 0026. Market briefs, community digests, search and the moderation helper

- Status: accepted (2026-12-07). Measured numbers still to add after the first staging run (see "Open items").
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

## Decision 6: the moderator helper only suggests

`aicommunity/classifier.ts` plugs into moderation's `registerAiClassifier()` seam and runs only when the Worker var `MODERATION_CLASSIFIER` is exactly `"ai"`.

- **When the model runs.** Not on every post: only when the heuristic score is in the grey band **0.3 to 0.7**, or the account is new (`wants()`, asked before moderation spends a call of its 150 a day). Above 0.7 the heuristic already holds it; below 0.3 it is fine. Most posts cost 0 neurons.
- **What it can do.** Raise a score, never lower one, and never to `block`: the score is capped at 0.79 (`hold` is 0.4, `block` is 0.8), so there is no auto-ban from a model. A held item reaches moderators through `reportHeld`, like any other.
- **Untrusted input.** The post is cut to 280 characters, stripped of links and handles, put between `<message>` tags in a `user` message, and the model has no tools. Its reply is parsed strictly: only the four known labels (`spam`, `scam`, `harassment`, `off_topic`) count, a score without a label is "no opinion", anything else is ignored.
- **Failure.** Empty budget, model error, bad JSON: the heuristic alone decides (moderation's seam catches it).
- **Moderators** see the labels and a plain "why held" line beside the item (`GET /api/v1/admin/moderation/ai-notes`), and mark the hold right or wrong (`POST .../ai-feedback`). The marks go to `ai_feedback` (item kind and id, moderator, labels, verdict; no text, no author) as the evaluation set for the next tuning. The labels travel on the queue's own `report_targets.labels` (the seam now merges the model's labels in), so nothing is copied.

## Decision 7: search by meaning, with the database as the judge

- **Index.** Vectorize `safecrack-posts`, 384 dimensions, cosine, model `@cf/baai/bge-small-en-v1.5`. Free allowance: 5 million stored dimensions and 30 million queried dimensions a month. We keep vectors for the newest **10,000** post sequence numbers (3.84 million dimensions) and the sweep drops older ones; that leaves about 68,000 searches a month.
- **What is stored.** An id and `{postId, scope, createdAt}`. No text, no wallet. Only public posts that are not held, deleted, removed or by a sanctioned author go in, at most 10 a tick, from a cursor.
- **What a search returns.** Vectorize supplies ids only. Every id is re-read from D1 (`postsByIds`) and dropped if the post is held, deleted, removed, by a blocked or muted author, or in a scope the viewer cannot read. A stale vector can therefore never show a post; the sweep (one page of 200 indexed posts a quiet tick) is hygiene.
- **Caps.** 20 searches a day per player, 1,500 a day for everyone (the free query allowance). Over a cap, an index error, or no result, the answer is the existing keyword search (`searchPosts`), labelled `mode: "keyword"`.

## Decision 8: trending topics are counted, then named once

Terms and bigrams are counted in code over public posts (a term must appear in at least two posts). Once a day the model may name the top 3 (label and one sentence) from the counted terms alone: no post text reaches that prompt. Names with numbers, links or a flagged score are dropped; the attempt is recorded so a bad model costs one call a day.

## Decision 9: the model sits behind a seam

`ai-assistant`'s gateway (ADR 0023, its PR) was not on `main` when this landed. `aimarket/gateway.ts` holds `runAi` and `embed` seams that answer "flag_off" until they are pointed at the real gateway, so every summary stays the free template and search stays keyword. Nothing else in this workstream calls `env.AI`.

## Eval results

`workers/platform/test/ai-evals.test.ts` runs `evals/market.json` (32 cases) and `evals/community.json` (29 cases) in CI against the code that ships: every template brief is grounded and carries the disclaimer; the validator accepts and rejects model texts as labelled; spam recall on the fixture set is at least 80% and false holds are under 5%; nothing forbidden (a wallet, a handle, a link) survives the cleaner. Measured numbers on the real model come after the first staging run.

## Open items (fill after the first staging run)

- Measured neurons per brief, per digest, per embedding batch and per classifier call, and the real AI briefs a day the bucket supports (needs the gateway and the `ai` binding: HUMAN-NEEDED H-AIMC).
- Eval results (`evals/market.json`, `evals/community.json`): grounded numbers 100%, hidden-wallet leaks 0, spam recall at least 80%, false holds under 5%.
