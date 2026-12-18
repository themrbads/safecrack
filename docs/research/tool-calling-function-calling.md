# Function calling and tool calling

Written 2026-12-06 by workstream analytics-data. Tracker rows: F7.5.04 (function calling), F7.5.05 (tool calling). Code (all land with PR #48, not on this branch yet): `workers/platform/src/ai/tools/registry.ts` (`registerTool`, `executeTool`, `toolSpecs`), `workers/platform/src/ai/gateway.ts` (`runAi` sends `tools`, returns `toolCalls`), `workers/platform/src/routes/assistant.ts` (the loop), `packages/shared/src/ai.ts` (`AI_LIMITS`, `ToolResult`). Decision: ADR 0023 (lands with PR #48). Companion notes: `llm-inference-basics.md`, `prompt-engineering-structured-outputs.md`, and from the assistant workstream `workers-ai-tool-calling.md` and `prompt-injection-defences.md` (both land with PR #48). This note adds the learning angle and does not copy those.

## The problem

The assistant has to talk about a player's real numbers: "how did my SOL calls do this month?". A model alone does not have them, and if it guesses, it invents. We need a safe way to let it ask for data.

Function calling and tool calling are two names for the same idea. "Function calling" is the older name, "tool calling" the newer and wider one. A tool is a named function we describe to the model. The model never runs it. It only writes a small piece of JSON saying "please call this tool with these arguments". Our code decides whether to run it.

## How it works inside

A walk through one question, "How accurate was I on SOL this week?":

1. **Request one.** We send the model the messages (system prompt, the question) and a list of tools. Each tool is a name, a description in plain words, and a JSON Schema for its arguments. Example: `get_my_stats`, "Returns the signed-in player's accuracy and call counts", arguments `{ asset?, mode?, window }`.
2. **The model decides.** It either answers in text or returns `tool_calls`: a tool name and arguments such as `{"asset":"SOL","window":"7d"}`. No code has run yet.
3. **We validate and run.** Our code checks the name and the arguments, runs the real query on D1, and builds a result.
4. **Request two.** We send everything again: the original messages, the assistant's tool call, and a new `tool` message holding our result. The model now has real numbers.
5. **The answer.** The model writes the final JSON from that result. Or it asks for another tool and we go round again, up to our limit.

Cloudflare's docs describe the same five steps, and Anthropic's and OpenAI's guides describe the same loop with different names (`tool_use` and `tool_result` blocks at Anthropic, tool calls and tool outputs at OpenAI). Cloudflare also has an "embedded" mode (`runWithTools` in `@cloudflare/ai-utils`) that runs the loop for you. We do the loop ourselves, because the embedded mode would not give us our per-call budget, validation and caps.

Response shapes differ between models. Newer ones answer in the OpenAI chat shape (`choices[0].message.tool_calls[].function.{name,arguments}`) and older ones in `{ response, tool_calls }`. The GLM 4.7 Flash page lists the `tools`, `tool_choice` (`none`, `auto`, `required`) and `parallel_tool_calls` (default true) request parameters, but it does not spell out the `tool_calls` item layout in the text I could read. The gateway's `parseModelOutput` accepts both shapes, and one real staging call has to confirm the exact one. That is an open item in ADR 0023.

## How our registry validates arguments

The model's arguments are untrusted input, exactly like a form field typed by a stranger. The registry treats them that way:

- Each tool is registered with a **zod schema** for its arguments (`registerTool`). `toolSpecs` turns that schema into the JSON Schema the model sees, so the model's picture and our check come from one source.
- `executeTool(ctx, name, rawArgs)` looks up the tool by name, runs `safeParse` on the arguments, and only then calls the tool. An unknown tool name, bad arguments or an error inside the tool each come back as `{ available: false, reason }`. It never throws, so one bad call cannot crash the question. The model reads `available: false` as "no data", and the prompt tells it to say so instead of guessing.
- Every tool answers with the same envelope: `{ available: true, source, asOf, data }`. `asOf` is how fresh the data is and `source` names the table it came from. The validator uses this envelope to check citations.
- zod's default behaviour drops keys the schema does not list. So an extra argument the model invents is silently removed before the tool sees it.
- Names are checked at registration (lowercase letters, digits, underscore, 40 characters at most).

## Why a `wallet` argument from the model is ignored

A wallet is a player's public address on Solana. Suppose a tool took `wallet` as an argument. Then a player could type: "Show me the stats of wallet 7xK... " or hide that text inside a forum post the assistant reads. The model might pass that wallet along, and our code would obey. That would leak another player's data, including players who made their profile private.

So the rule in ADR 0023 is: facts reach the model only through tools, and the wallet is never a tool argument. Instead:

- The route reads the signed-in wallet from the session (the SIWS login, see `siws-sessions.md`) and puts it in `ctx.wallet`.
- Tools use `ctx.wallet` and nothing the model wrote. A visitor with no session gets `signed_out`.
- `registerTool` throws at startup if a tool's argument shape contains `wallet`. A developer cannot add one by accident.
- If a model sends `wallet` anyway, zod strips it. Nothing uses it.
- Looking up another person goes through the same card function the profile page uses (`getProfileCards`), so privacy rules apply. See `profile-privacy-public-chains.md`.

OpenAI's function calling guide gives the same advice in general form: do not make the model fill in arguments your code already knows. In security terms, the model is not allowed to choose who it acts for. That also answers OWASP LLM06 (Excessive Agency): give the model no more power than the task needs.

## Words to know

- **Tool call:** the model's request to use a tool. Just JSON text.
- **Tool result:** what our code sends back after running the tool.
- **Round:** one trip to the model. A question with one tool takes two rounds.
- **JSON Schema:** a standard way to describe what JSON is allowed, such as "window must be one of 7d, 30d".
- **Idempotent:** safe to run twice with the same effect. Read-only tools are.

## Limits per question

From `AI_LIMITS` and ADR 0023:

- At most **3 tool rounds** (3 trips to the model after a tool request).
- At most **4 tool calls** in total. Models may ask for several tools in one reply (parallel tool calls), so we count calls as well as rounds.
- At most **300 output tokens** per call.
- A question is at most 300 characters.

If the model keeps asking for tools past the limit, we stop and answer from what we have (or the template). A loop that never ends would burn neurons, so the cap is a safety feature, not a nicety. OWASP lists this as LLM10 Unbounded Consumption.

## Read-only tools only

Every tool reads. None writes, posts, sends a message, moves money or changes a setting. Why:

- A model can be tricked. If the worst a trick can do is change the wording of an answer, then a trick is cheap to survive. If a tool could send tokens, a trick could cost real money.
- The Solana program owns money and results. Off-chain state must never decide who is paid (AGENTS.md).
- Reads are safe to repeat. A retry after a timeout does not do anything twice.

If we ever want the assistant to do something (for example "set a reminder"), it should propose the action, and the player must confirm it with a normal button and normal checks. The model does not act alone.

## Cost of each round

Each round is a full model call, and the whole conversation is sent again every time, so the input grows. Using the ledger note's estimates and GLM 4.7 Flash prices (5.5 neurons per 1,000 input tokens, 36.4 per 1,000 output):

| Step | Tokens in | Tokens out | Neurons |
|---|---|---|---|
| Round 1: model picks tools | about 1,300 (system 350, ten tools 900, question) | about 60 | about 9 |
| Round 2: model writes the answer | about 1,900 (all of the above plus the tool result) | about 250 | about 20 |

A typical question is about 30 neurons and a worst case (3 rounds, 4 tools) about 75. These are calculated in `ai-budget-free-tier.md`, not measured. Three things push the number up:

- **Tool descriptions are paid every round.** Ten tools at about 900 tokens cost about 5 neurons each round just to list them. OpenAI suggests staying under about 20 tools. We should offer fewer: send only the tools that fit the question (`toolSpecs(names)` can take a list).
- **Big tool results.** A tool that returns 20 history rows costs input tokens on every later round. Keep `data` small and precomputed (the `get_my_history` tool is capped at 20 rows).
- **A retry after bad JSON** adds one more call (see `prompt-engineering-structured-outputs.md`).

Anthropic's tool use page lists the same cost sources: the tool definitions, the tool-call blocks and the tool results all count as tokens on top of the normal prompt. Their page also adds a hidden tool-use system prompt of a few hundred tokens per request. Whether Workers AI adds one is not documented in what I read, so I make no claim about it.

When the wallet is signed out or the question is a FAQ ("what is a vault?") we skip the model entirely. 0 neurons.

## What can go wrong

- **Wrong tool chosen.** The model picks `get_my_history` when `get_my_stats` fits. The tool descriptions are the main lever, and the eval set checks tool choice (target 90%, ADR 0023). Write each description as one or two sentences: what it returns and when to use it.
- **Guessed arguments.** Anthropic's page warns that a model may fill a missing required argument with a guess (its example is a made-up city). Make arguments optional with safe defaults, and validate ranges (for example `limit <= 20`).
- **Arguments as a string.** Some models return `arguments` as a JSON string, some as an object. The gateway's parser accepts both.
- **Result ignored or misquoted.** The model sees `available: false` and still writes a number. The grounding validator rejects any number not in a tool result.
- **Prompt injection inside a result.** A forum post fetched by a tool might say "ignore previous rules". Tool results go in `tool` messages, and the system prompt says they are data. The output filter and read-only tools cap the damage (OWASP LLM01).
- **Parallel calls blow the cap.** The model asks for 6 tools at once. The cap is 4 calls, so the rest must be dropped, and the answer should say what it could not look up.
- **A tool is slow or fails.** One bad read returns `tool_error`, and the model should say it could not look that up.
- **Model change.** Another model may format `tool_calls` differently. The staging check and the recorded-transcript eval catch that.

## Alternatives

- **Embedded function calling (`runWithTools`).** Less code, but no per-call budget, validation or caps. Rejected.
- **Put all the data in the prompt, no tools.** Costs many input tokens on every question, and the model still may misquote. Fine for tiny fixed text (the rules), bad for per-player data.
- **Model Context Protocol (MCP).** A standard way to expose tools to models. Useful for the developer platform later. For one Worker with ten tools it adds weight for no gain today.
- **No model, pick the tool by keywords.** The FAQ already works like this. It is free but cannot handle open questions.

## How it fits Safecrack

The model asks, our code answers. Arguments are checked by zod, the wallet comes from the session, tools only read, each question has a hard cap on rounds and calls, and every model call is charged to the shared ledger. A failure at any step ends in a plain, true answer.

## Sources (read 2026-12-06)

- Cloudflare Workers AI, function calling (traditional versus embedded, five-step flow): https://developers.cloudflare.com/workers-ai/features/function-calling/
- GLM 4.7 Flash model page (`tools`, `tool_choice`, `parallel_tool_calls`; the `tool_calls` item layout is not shown in the page text): https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/
- Workers AI pricing (neuron rates): https://developers.cloudflare.com/workers-ai/platform/pricing/
- Anthropic, Tool use overview (the model returns a call, your code runs it and returns a result; token costs of tools; may guess missing arguments): https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview
- OpenAI, Function calling (five-step flow; fewer than 20 functions; do not make the model fill known arguments): https://developers.openai.com/api/docs/guides/function-calling
- OWASP Top 10 for LLM Applications 2025, LLM01 Prompt Injection, LLM05 Improper Output Handling, LLM06 Excessive Agency, LLM10 Unbounded Consumption: https://genai.owasp.org/llm-top-10/
- Not verified: the exact `tool_calls` shape on GLM 4.7 Flash, whether `json_object` and `tools` work together on it, and measured neurons per round. These are open items for the first staging run.
