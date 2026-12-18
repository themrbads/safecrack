# Sharing 10,000 neurons a day

Written 2026-12-06 by workstream ai-assistant. Code: `workers/platform/src/ai/budget.ts`. Decision: [ADR 0023](../adr/0023-ai-gateway-budget-grounding.md).

## The problem

Cloudflare gives the account 10,000 neurons a day, free. Four features want them: the assistant, market summaries, community digests and the moderation classifier (plus embeddings later). If one feature uses them all by noon, the others are dark until 00:00 UTC. And past the allowance calls fail, so the app needs a plan for that moment.

## What a neuron is

A neuron is Cloudflare's unit of GPU work, priced per token and per model. At $0.011 per 1,000 neurons, GLM 4.7 Flash costs 5,500 neurons per million input tokens and 36,364 per million output tokens.

## Cost of one assistant question (calculated, not yet measured)

A question sends the system prompt (about 350 tokens), the tool list (about 900 tokens for ten tools), the question, then after each tool the tool result (about 150 to 300 tokens), and the model writes at most 300 tokens.

- Round 1 (model picks tools): about 1,300 tokens in, 60 out = 7.2 + 2.2 = **about 9 neurons**.
- Round 2 (model writes the answer): about 1,900 in, 250 out = 10.5 + 9.1 = **about 20 neurons**.
- A typical question: **about 30 neurons**. A worst case (3 tool rounds, 4 tools): about 75.

So the chat bucket of 5,000 neurons pays for about 165 typical questions a day, or about 65 worst-case ones. With a 10-question cap per player, that is 17 to 50 active players a day on the model, and the FAQ (0 neurons) plus the answer cache (0 neurons) stretch it further. If the real number is 3x worse than this calculation the budget still can't be overspent, because the ledger is the limit. **The real figure must be measured on staging** (`ai_budget.calls` and `used` per day, and the `ai call` log lines). The ADR has a slot for it.

## Design

- **A ledger in D1**, one row per UTC day and bucket: `ai_budget(day, bucket, used, calls)`. To spend, one statement: insert the first row of the day, or add to it **only if** `used + n <= bucket cap` and `day total + n <= 90% of 10,000`. `meta.changes` tells us if it fit. D1 serialises writes, so ten parallel requests can't overspend (tested).
- **Reserve, then settle.** Before a call we reserve the worst case (whole prompt in, full output allowance out). After the call we replace it with the real `usage` numbers. A failed call gives the reservation back.
- **90% stop line, 5% reserve.** Buckets add up to 9,500. Nothing may push the day's total past 9,000, so our estimates can be off by 10% before Cloudflare's own limit bites.
- **Why not Durable Objects or KV for the ledger.** KV allows only 1,000 writes a day on the free plan. A DO works (the existing `spendBudget`), but its counter can't enforce two limits (bucket and day total) in one step, and we want the numbers visible in SQL. D1 cost per model call is 1 write to reserve and 1 to settle, so 4 rounds of 10 questions each for 200 players is about 16,000 writes, well under 100,000.
- **Per-user cap** (`ai_usage_user`): a count per wallet per day. Only the count is stored.
- **Cache.** The same wallet asking the same thing with the same tool results gets the earlier answer for 10 minutes at 0 neurons. Market and discussion summaries are cached for everybody (`ai_cache`) and made once per window.

## What happens past the limit

Our ledger stops us at 9,000, so Cloudflare's wall is never reached. If it is anyway (our estimate was low), the call fails, `runAi` answers `model_error`, and the feature shows its non-AI answer. Nobody is billed on the free plan.

## Sources (read 2026-12-06)

- https://developers.cloudflare.com/workers-ai/platform/pricing/
- https://developers.cloudflare.com/d1/platform/limits/ (D1 free: 100,000 rows written a day)
- Brief `docs/roadmap/briefs/ai-assistant.md`, section 2.
