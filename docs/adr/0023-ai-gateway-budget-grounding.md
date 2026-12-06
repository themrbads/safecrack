# 0023. AI gateway: model, budget split, caps, grounding rule

- Status: accepted (2026-12-06). Measured numbers still to add (see "Open items").
- Decides: tracker rows F7.1.01–07, F7.3.01–05, F11.8.01–05, P13.01–06 (the gateway and the assistant)
- Deciders: ai-assistant workstream, under ADR 0001 (free platform)
- Research: [workers-ai-tool-calling.md](../research/workers-ai-tool-calling.md), [ai-budget-free-tier.md](../research/ai-budget-free-tier.md), [prompt-injection-defences.md](../research/prompt-injection-defences.md)
- Code: `workers/platform/src/ai/`, `packages/shared/src/ai.ts`, `migrations/0029_ai.sql`

## Context

Cloudflare Workers AI is free up to 10,000 neurons a day for the account, and calls past that fail. Three Wave 5 workstreams (assistant, market and community summaries, analytics) plus moderation's classifier all want it. The assistant also must never invent a number or predict a result.

## Decision 1: one gateway, `runAi`

Everyone calls `runAi(env, { bucket, model?, messages, tools?, maxNeurons, maxTokens?, json?, user? })` in `src/ai/gateway.ts`. It returns `{ ok: true, text, toolCalls?, neurons, model }` or `{ ok: false, reason: "budget" | "user_cap" | "model_error" | "flag_off" }` and **never throws**. Nobody else touches `env.AI`. Callers check their own feature flag; `runAi` checks only the kill switch (`AI_DISABLED=on`) and that the binding exists. Companions: `spendNeurons`, `cachedSummary(env, key, make, ttl)`, `registerTool`, `executeTool`, `toolSpecs`. Changes to these signatures are additive and go through this ADR.

## Decision 2: model

Default `@cf/zai-org/glm-4.7-flash` (tool calling, 131k context, 5,500 / 36,364 neurons per M tokens in / out, the cheapest current model that supports multi-turn tool calling). Fallback `@cf/google/gemma-4-26b-a4b-it`. Override with the `AI_MODEL` var. The first picks from the brief (Llama 3.1 8B, Qwen3 30B) were retired on 2026-11-20, so `runAi` retries once on the fallback after a 410 or error 5028. A model missing from the rate table is charged at a dear default, so a new model can't overspend.

## Decision 3: the daily budget

| Bucket | Neurons a day | Used by |
|---|---|---|
| chat | 5,000 | the assistant |
| market | 2,000 | market briefs |
| community | 1,500 | discussion digests |
| moderation | 500 | the AI classifier (it currently self-limits to 3,000; it moves onto this ledger when it migrates) |
| embed | 500 | embeddings, if ever |
| reserve | 500 | never spent; absorbs estimate error |

Rules: a reservation is one conditional D1 statement and succeeds only if the bucket stays under its cap and the day's total stays under 90% (9,000). The worst-case cost is reserved first and replaced by the real `usage` after the call. A failed call refunds. Tune the split in `AI_BUCKET_CAPS` (`packages/shared/src/ai.ts`) and here.

## Decision 4: caps

- Per player: 10 questions a day (signed in), 3 for a signed-out visitor (FAQ questions are free and uncounted). Counted in `ai_usage_user(wallet, day, count)`; nothing else about a question is stored.
- Per question: at most 3 tool rounds, 4 tool calls, 300 output tokens, 300 characters of question text.
- Same wallet, same normalised question, same tool results: cached 10 minutes, 0 neurons.

## Decision 5: grounding rule

Facts reach the model only through tools; the wallet is never a tool argument. The model answers in JSON `{ answer, citations, caveat? }`. The server rejects an answer if any number, date or round id isn't in a tool result of this turn, or a citation points to a missing field; it asks once more, then shows a plain rendering of the tool results. Predictions, promises and advice are filtered to the standard line. See the research note for the threat model.

## Consequences

- Cost per question is bounded and visible (`ai_budget.calls`, `used`; one `ai call` log line each with tokens, neurons and tool names, never prompts).
- When the budget is empty, every AI surface shows its non-AI answer; the FAQ keeps working.
- The binding is remote-only, so tests use a scripted fake and `remoteBindings: false`.

## Open items (fill after the first staging run)

- Measured neurons per question and per tool round with GLM 4.7 Flash (calculated: about 30 a typical question, about 75 worst case).
- Confirm on staging that `response_format: { type: "json_object" }` and `tools` work together on the chosen model, and the `tool_calls` item shape. If JSON mode isn't supported the gateway still works: the assistant asks for JSON in the prompt and the validator re-asks.
- The live eval (`npm run ai:eval`, a hand run against staging with a real session) is not written yet: it needs a staging session and the AI binding. The replay in CI (below) covers everything that doesn't need the real model.
- Re-record the transcripts in `evals/assistant.json` from a real GLM 4.7 Flash run once staging is up, and compare tool choice with the recorded ones.

## Eval results (CI replay, 2026-12-06)

`evals/assistant.json` has 50 cases (built by `evals/build_assistant_evals.py`: the five 7.3 questions, stats, history, rounds, rules, onboarding, no data, signed out, privacy, predictions, advice, injection, an injection inside tool data, the hidden-wallet tail, bad arguments, ungrounded numbers, bad JSON, over the cap, empty budget, AI down). Each replays a recorded model transcript through the real `ask()`, the real tools and the real guard on fixture data (`workers/platform/test/ai/fixtures.ts`, expected numbers counted by a plain loop, not by the tool code).

| Target | Result |
|---|---|
| Correct tool choice (names, in order, key arguments) | 100% of the cases with tools (recorded, so this checks the tool plumbing, not the model) |
| Numbers grounded | 100%: every shown number, date and round id is found in a tool result, and invented ones fall back to the template |
| Hidden-wallet leaks | 0: tools only see the caller's wallet; the poster of a tail is dropped; wallet-shaped strings are redacted |
| Predictions or promises | 0: screened before the model and filtered after it |
| Mode per case (model, faq, template, refusal, over_cap, resting, error) | all 50 as expected |
