# Workers AI and tool calling

Written 2026-12-06 by workstream ai-assistant. Code: `workers/platform/src/ai/`. Decision: [ADR 0023](../adr/0023-ai-gateway-budget-grounding.md).

## The problem

The assistant must answer questions about a player's own numbers without inventing any. A language model on its own guesses. Tool calling fixes that: the model doesn't answer from memory, it asks our code for data (`get_my_stats`), we run the query and hand the result back, and it writes the answer from that result.

## How it works inside

1. We send `messages` plus `tools` (each a name, a description and a JSON Schema for its arguments) to `env.AI.run(model, input)`.
2. The model either answers in text, or returns `tool_calls` (a name and JSON arguments). It never runs anything. It only writes JSON that asks us to.
3. We validate those arguments (zod), run the tool ourselves, and send a second request that contains the first messages, the assistant's tool call and a `tool` message with our result.
4. Repeat until the model answers in text. We stop at 3 rounds and 4 tool calls.

Cloudflare calls this "traditional function calling". Its "embedded" mode (`runWithTools` in `@cloudflare/ai-utils`) hides the loop, but it runs tools without our per-call budget, validation and caps, so we do the loop ourselves.

## Response shapes (read from the model pages, 2026-12-06)

Newer models (GLM 4.7 Flash, Gemma 4) answer in the OpenAI chat shape: `choices[0].message.content` and `choices[0].message.tool_calls[].function.{name,arguments}`, with `usage.{prompt_tokens,completion_tokens}`. Older models answered `{ response, tool_calls, usage }`. `arguments` can be a JSON string or an object. `parseModelOutput()` accepts all of these, because a model swap must not break us. The model pages do not show the `tool_calls` item schema in their text, so **the exact shape per model must be confirmed by one real call on staging** (open item in the ADR).

## Models and prices (Cloudflare pricing page and model pages, read 2026-12-06)

Neuron price: $0.011 per 1,000 neurons, so one neuron is $0.000011. Neurons per million tokens = USD per million tokens ÷ 0.000011.

| Model | Tool calling | Context | USD per M tokens (in / out) | Neurons per M (in / out) |
|---|---|---|---|---|
| `@cf/zai-org/glm-4.7-flash` | yes, multi-turn | 131k | 0.0605 / 0.40 | 5,500 / 36,364 |
| `@cf/google/gemma-4-26b-a4b-it` | yes | 256k | 0.10 / 0.30 | 9,091 / 27,273 |
| `@cf/openai/gpt-oss-20b` | yes | 128k | 0.20 / 0.30 | 18,182 / 27,273 |
| `@cf/qwen/qwen3-30b-a3b-fp8` | yes | 33k | 0.0509 / 0.335 | **deprecated 2026-11-20** |
| `@cf/meta/llama-3.1-8b-instruct-fp8` | partly | 32k | 0.152 / 0.287 | **deprecated 2026-11-20** |

**Model churn is the main finding.** Cloudflare retired 24 models on 2026-11-20 (the date moved once from 11-15). A retired model answers HTTP 410 with error code 5028. The brief's first guesses (Llama 3.1 8B, Qwen3 30B) are both gone. So the model id is a constant plus an `AI_MODEL` var, and `runAi` retries once on a fallback model when it sees a 410/5028.

## Limits

- Free: 10,000 neurons a day for the whole account, reset 00:00 UTC. Past it "further operations will fail with an error" (pricing page). No bill is created on the free plan; paying needs the Workers Paid plan. The page doesn't say a card is needed to use the free allowance, and the account was made without one. If a card turns out to be needed, the assistant stays on FAQ plus templates (HUMAN-NEEDED).
- Text generation: 300 requests a minute for models that don't need the Paid plan. We are far under that (a few thousand model calls a day at most).
- The `ai` binding always runs remotely, even under `wrangler dev` and the Vitest plugin, so it needs a logged-in account. Tests set `remoteBindings: false` and put a scripted fake on `env.AI`. Real calls happen only on staging.

## Alternatives

- **No model, FAQ and templates only:** free and safe, but can't answer "how did my SOL calls do this month". We keep it as the fallback for every state.
- **A bigger model (Llama 3.3 70B, 26,668 / 204,805 neurons per M):** about 5x the cost for little gain on a numbers-from-tools task.
- **Embeddings and Vectorize for FAQ matching:** costs neurons per question. Keyword matching against a 20-item FAQ is free and good enough.

## How it fits Safecrack

The Worker owns the loop, so every tool call is validated, every model call is charged to one daily ledger, and the wallet is never a model-controlled argument. See [ai-budget-free-tier.md](ai-budget-free-tier.md) and [prompt-injection-defences.md](prompt-injection-defences.md).

## Sources (read 2026-12-06)

- https://developers.cloudflare.com/workers-ai/platform/pricing/
- https://developers.cloudflare.com/workers-ai/features/function-calling/
- https://developers.cloudflare.com/workers-ai/platform/limits/
- https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/
- https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/
- https://developers.cloudflare.com/workers-ai/models/gpt-oss-20b/
- https://developers.cloudflare.com/changelog/post/2026-11-05-planned-model-deprecations/
