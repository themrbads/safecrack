# Cached, grounded summaries on a free AI budget

Written 2026-12-06 by workstream ai-market-community. Code: `workers/platform/src/aimarket/`, `workers/platform/src/aicommunity/`. Decision: [ADR 0026](../adr/0026-ai-market-community.md). Builds on [ADR 0023](../adr/0023-ai-gateway-budget-grounding.md) (the shared gateway).

## The problem

Players want a quick read of "what did SOL and BTC just do?" and "what is my community talking about?" without asking. A language model can write that, but three things go wrong on a free plan:

1. **Cost.** If every reader triggers a model call, ten visitors burn the day's neurons. Workers AI gives the whole account 10,000 neurons a day, shared by the assistant, moderation and embeddings.
2. **Invented numbers.** Models write fluent prices and percentages that never happened. A wrong "SOL moved 2.4%" in our voice is worse than no summary.
3. **Forecasts.** Safecrack explains the past. A model that says "SOL is likely to rise" turns a game into financial advice.

## How we solve it

**Generate once, store, serve rows.** A summary is made at most once per round (market) or per day (community) by a cron job and stored in D1. A reader's request is one indexed read with `Cache-Control: max-age=60`. No request ever starts a model call. This is the "summary cache" pattern: the cost is per window, not per reader.

**Facts before words.** `market_facts()` is plain SQL and arithmetic: last price, changes over 15 minutes, 1 hour, 24 hours and 7 days, the 24 hour range, realised volatility, how the crowd did. The model gets that JSON and nothing else. It never sees a post, a name or a wallet in the market path, so there is no injection surface.

**Template first, AI second.** Every row starts as a template: fixed sentences filled from the facts. It is free and always correct. The AI row only replaces it when the budget allows and the validator passes. If the budget is empty, the model errors, or a number is not in the facts, the template stays.

**Validator, not trust.** Each number in the model's text must match a number in the facts (after rounding to 0, 1 or 2 decimals, sign dropped). Words that forecast ("will", "expected", "target", "buy") reject the text. The volatility label is copied from the facts, never taken from the model. This is the same rule `ai-assistant` uses (ADR 0023, grounding).

## Cost, calculated with today's rates

GLM 4.7 Flash: 5,500 neurons per million input tokens, 36,364 per million output tokens (ai-assistant's measurements, price page read 2026-12-06).

- A brief: about 450 tokens in (system line plus facts JSON), at most 180 tokens out.
- In: 450 x 5,500 / 1e6 = 2.5 neurons. Out: 180 x 36,364 / 1e6 = 6.5 neurons. **About 9 neurons per brief**; the gateway reserves the worst case (about 12) first and settles to the real figure.
- The `market` bucket (2,000 neurons) would pay for roughly 200 briefs a day, but rounds come every 15 minutes for two assets, 192 a day, and the bucket is shared with nothing else. We still choose: a daily soft cap of 60 AI briefs (about 540 neurons) so a measuring error on staging never starves the other buckets, and the rest stay templates. See ADR 0026 for the choice rule.
- A community digest: about 1,100 tokens in (20 posts at 280 characters is about 1,600 characters per 4 = 400 tokens, plus counts and the system line), 220 out: 6 + 8 = **about 14 neurons**. The `community` bucket (1,500) pays for about 100 digests a day.

## Limits

- Workers AI free: 10,000 neurons a day, reset 00:00 UTC, past it calls fail and nobody is billed.
- D1: one summary row per asset per round is about 192 writes a day, far under 100,000.
- Cron: each tick has 10 ms CPU and a shared budget of subrequests and D1 calls. The market job uses at most 1 external fetch plus 3 or 4 D1 calls, and does one thing per tick (see `jobs.ts`).

## Alternatives considered

- **Generate on first read.** Cheaper to build, but a burst of readers after a quiet hour all race for the model and the first reader waits seconds. Rejected.
- **Streaming the facts straight to the UI with no prose.** Free and exact, and the template covers it. The AI text is a nicety, never required.
- **An external LLM.** Not free. Not allowed (AGENTS.md).

## How it fits Safecrack

The brief feeds the assistant's `get_market_brief` tool (cached row, 0 neurons) and a "Market" card on `/insights` and the round page. Every brief ends with "Description of the past, not a forecast."

## Sources (read 2026-12-06)

- Workers AI pricing and the free allowance: https://developers.cloudflare.com/workers-ai/platform/pricing/
- ADR 0023 and `docs/research/ai-budget-free-tier.md` (the ledger, the buckets).
- OWASP Top 10 for LLM Applications, LLM09 Overreliance: https://genai.owasp.org/llm-top-10/
