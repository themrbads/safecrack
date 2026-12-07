# Large language models and inference: what we are paying neurons for

Written 2026-12-06 by workstream analytics-data. Tracker rows: F7.5.01 (large language models), F7.5.11 (model inference). Code (all land with PR #48, not on this branch yet): `workers/platform/src/ai/gateway.ts` (`runAi`), `workers/platform/src/ai/budget.ts` (the neuron ledger), `packages/shared/src/ai.ts` (`AI_RATES`, `AI_LIMITS`, `AI_BUCKET_CAPS`). Decision: ADR 0023 (lands with PR #48). Deeper notes from the assistant workstream, also landing with PR #48: `workers-ai-tool-calling.md` (models and prices) and `ai-budget-free-tier.md` (the ledger). This note does not repeat them. It explains the ideas underneath.

## The problem

Safecrack's assistant, market briefs and community digests all call a language model. Heris needs to know what that model is, what a call costs, and why the free allowance of 10,000 neurons a day shapes almost every design choice. Without that, "why can't we just let it answer anything?" has no good answer.

## What a large language model is

A large language model (LLM) is a program that, given some text, predicts what text most likely comes next. It does this one small piece at a time, over and over, until it stops. That is all it does. It does not look anything up, it does not run code, and it does not know today's date unless the text says so.

Two consequences matter for us:

- It writes fluent text whether or not the text is true. A made-up number reads just like a real one. This is called a hallucination. Our answer to it is in `prompt-injection-defences.md` (lands with PR #48): the model may only quote numbers that a tool returned.
- Its knowledge stops at a training cutoff. It has never seen a Safecrack vault. Anything about our game has to be put in front of it as text, every time.

## Tokens

A model does not read letters or words. It reads tokens, which are chunks of text, often a short word or part of a word. OpenAI's help page gives two rules of thumb for English: one token is about 4 characters, and 100 tokens is about 75 words. These are estimates. Other languages, code and numbers often take more tokens per character. Each model family has its own tokenizer, so the same sentence can be a different count on a different model.

Worked example. The sentence "How did my SOL calls do this week?" is 35 characters, so roughly 9 tokens. Our system prompt of about 350 tokens (an estimate in `ai-budget-free-tier.md`) is roughly 1,400 characters.

Tokens are what everything is counted in: the price, the limit on how much fits, and the speed.

## Context window

The context window is the most tokens the model can hold in one request: your instructions, the conversation so far, tool results, and the answer it writes. For `@cf/zai-org/glm-4.7-flash` Cloudflare lists 131,072 tokens. The model has no memory between requests. If it should "remember" the last question, we send it again. That is why a request gets bigger each time it goes back and forth with tools (see `tool-calling-function-calling.md`).

We never get near 131k. Our budget stops us far sooner: a typical question sends about 1,300 to 1,900 tokens.

## Training versus inference

- **Training** is how the model was made. The company that built the model (not Cloudflare, not us) ran enormous amounts of text through huge numbers of GPUs for a long time. The result is a file of numbers called weights. We do none of this and never will on the free plan.
- **Inference** is using the finished model. A request goes in, the model reads the tokens, and it produces new tokens one at a time. Every call to `env.AI.run(...)` is inference.

Inference splits into two parts, and they matter for cost:

1. **Reading the input** (the prompt). The model processes all input tokens at once. Cheap per token.
2. **Writing the output.** The model writes one token, feeds it back in, writes the next. Slower and dearer per token.

Look at the real prices. For GLM 4.7 Flash, Cloudflare charges 5,500 neurons per million input tokens and 36,400 per million output tokens (rounded on the page; our table uses 36,364). Output costs about 6.6 times as much per token. So a short, to-the-point answer saves more than a short prompt.

## What a neuron is

A neuron is Cloudflare's unit for the GPU work a request uses. The pricing page says neurons measure that compute, and it shows each model's price twice, per million tokens in dollars and per million tokens in neurons, so models can be compared. Cloudflare does not publish a formula from tokens to neurons beyond that table. The conversion is just the model's price per million tokens divided by the price of one neuron:

- $0.011 per 1,000 neurons, so one neuron is $0.000011.
- GLM 4.7 Flash input: $0.060 per million tokens, divided by $0.000011, is about 5,500 neurons per million, or 5.5 neurons per 1,000 tokens.
- Output: $0.40 per million, so about 36,364 neurons per million, or 36.4 neurons per 1,000 tokens.

Example, one model call with 1,300 tokens in and 60 tokens out:

- Input: 1,300 / 1,000 x 5.5 = 7.2 neurons.
- Output: 60 / 1,000 x 36.4 = 2.2 neurons.
- Total about 9 neurons.

The same figures give the day's ceiling. 10,000 neurons buy about 1.8 million input tokens, or about 275,000 output tokens, or some mix. A neuron count depends on the model, so changing the model changes every number in this note. `AI_RATES` in `packages/shared/src/ai.ts` holds the table, and a model missing from it is charged a deliberately high default so a new model cannot overspend.

## Why 10,000 neurons a day shapes the design

On Workers Free the allowance is 10,000 neurons per day, resetting at 00:00 UTC. The pricing page says past the limit "further operations will fail with an error". There is no bill on the free plan, and going further needs Workers Paid, which this project will not use (AGENTS.md: $0, no card). That has direct design effects:

- **One gateway, one ledger.** Four features share the allowance, so every call goes through `runAi`, which reserves neurons in D1 first and settles after. See `ai-budget-free-tier.md`.
- **Buckets and a stop line.** The day is split (chat 5,000, market 2,000, community 1,500, moderation 500, embed 500, reserve 500) and the total never goes past 9,000, so our estimate can be 10% wrong without hitting Cloudflare's wall.
- **Small outputs.** The assistant is capped at 300 output tokens because output is the dear part.
- **Per-player caps.** 10 questions a day signed in, 3 for a visitor.
- **Caches.** The same question with the same data costs 0 neurons for 10 minutes. Market and community summaries are made once and shown to everyone.
- **Non-AI fallbacks.** FAQ matching and templates cost 0 neurons. When the budget is empty the app still answers.
- **Precompute.** Numbers come from D1 tables we already maintain, not from the model.

The ledger estimate says a typical question is about 30 neurons and a worst case about 75. These are calculated, not measured. At 30 neurons the 5,000 chat bucket pays for about 165 questions a day. That is not many, which is why caches and fallbacks are not optional.

## Latency

A model call takes time because output is written one token at a time. A longer answer takes longer. A request that needs a tool is two or more calls in a row, so the waits add up. I could not find a latency figure for GLM 4.7 Flash in Cloudflare's docs, so I give none. The gateway gives each call 20 seconds (`AI_LIMITS.modelTimeoutMs`) and then falls back to the non-AI answer. Real timings are an open item for the first staging run. Until then, the app should show progress ("Looking at your stats...") and never block a page on a model call.

The text generation rate limit is 300 requests a minute for models that do not need the Paid plan (Cloudflare limits page). We are far below that.

## Temperature

Temperature controls how adventurous the next-token choice is. At 0 the model almost always picks the likeliest token, so the same question gives nearly the same answer. At higher values it picks less likely tokens more often, which reads as more varied and more error-prone. The GLM 4.7 Flash page lists temperature from 0 to 2. Our gateway sends 0.2. For an assistant that must quote numbers, low is right. Low does not mean always identical. Do not build a test that expects word-for-word output (the eval set checks facts and tool choice instead).

## Choosing a model, and why model ids change

We need three things from a model: tool calling, a big enough context, and a low price per token. On 2026-12-06 the cheapest current one that does multi-turn tool calling is GLM 4.7 Flash, with Gemma 4 26B as fallback.

Model ids change often. A model id like `@cf/zai-org/glm-4.7-flash` names one exact version. Cloudflare's changelog says 24 models were retired on 2026-11-20 (the date first said 11-15 moved). A retired model answers HTTP 410 with error code 5028. The list included `@cf/meta/llama-3.1-8b-instruct-fp8` and `@cf/qwen/qwen3-30b-a3b-fp8`, which were the first picks in our brief. So:

- The id is one constant plus an `AI_MODEL` variable, never scattered through the code.
- `runAi` retries once on the fallback model when it sees a 410 or 5028.
- Rates live in one table, so a swap is one edit.
- Re-check the model catalog before each wave, and read the changelog.

## What can go wrong

- **A new model costs more than the table says.** Handled: unknown models get the high default rate.
- **The model parameter names change.** The GLM page marks `max_tokens` deprecated in favour of `max_completion_tokens`, and our gateway sends `max_tokens`. Whether Cloudflare still honours it is not stated. If it is ignored, the 300-token cap does not apply and cost rises. Check on staging by sending a long question and reading the real output tokens.
- **Cost estimates drift.** We estimate before a call (about 4 characters per token) and settle with the real `usage` after. If a model omits `usage`, we fall back to the estimate.
- **Local tests are not free.** Cloudflare says inference run under Wrangler counts toward the same limits, and the binding is always remote. Tests use a fake `env.AI`.

## Words to know

- **Prompt:** the text we send in. **Completion:** the text the model writes back.
- **Weights:** the numbers that make up a trained model.
- **Hallucination:** a fluent answer that is not true.
- **Binding:** how a Worker reaches a Cloudflare service. Ours is `env.AI`.

## Alternatives

- **Hosted frontier models (Claude, GPT).** Better answers, but they need a card and paid API keys. Ruled out by the $0 rule.
- **A model on a rented GPU.** Not free.
- **No model at all.** FAQ plus templates. We keep it as the fallback for every state, and it is the real safety net.

## How it fits Safecrack

The model is a writer, not a source of facts. Our tables hold the numbers, tools fetch them, and the model puts them into a sentence. Because every token costs neurons, we keep prompts short, outputs short, caches long, and a non-AI answer ready.

## Sources (read 2026-12-06)

- Workers AI pricing (10,000 neurons a day, $0.011 per 1,000, reset 00:00 UTC, GLM 4.7 Flash rates): https://developers.cloudflare.com/workers-ai/platform/pricing/
- Workers AI limits (300 requests a minute for text generation, local mode counts): https://developers.cloudflare.com/workers-ai/platform/limits/
- GLM 4.7 Flash model page (131,072 context, temperature 0 to 2, `max_completion_tokens`, `tool_choice`): https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/
- Planned model deprecations (24 models, 2026-11-20, HTTP 410, code 5028): https://developers.cloudflare.com/changelog/post/2026-11-05-planned-model-deprecations/
- OpenAI, what tokens are and how to count them (4 characters, 75 words per 100 tokens): https://help.openai.com/en/articles/4936856-what-are-tokens-and-how-to-count-them
- OWASP Top 10 for LLM Applications 2025, LLM09 Misinformation and LLM10 Unbounded Consumption: https://genai.owasp.org/llm-top-10/
- Not verified: Workers AI latency for any model, and how Cloudflare converts tokens to neurons internally (only the price table is published).
