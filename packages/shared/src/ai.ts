/**
 * Shared AI contract (roadmap 7.1, 7.3, 11.8). Owned by workstream: ai-assistant. ADR 0023.
 *
 * One free Workers AI allowance (10,000 neurons a day) is shared by the assistant, the market and
 * community summaries, moderation and embeddings. This file holds the budget split, the limits,
 * the model rate table, and the types of the gateway (`runAi`), the tool registry and the
 * assistant's answers, so the Worker, the app and the other two Wave 5 sessions agree.
 * Browser-safe: no Worker types in here.
 */
import { z } from "zod";

// ---------------------------------------------------------------------------------------------
// Budget
// ---------------------------------------------------------------------------------------------

export const AI_BUCKETS = ["chat", "market", "community", "moderation", "embed"] as const;
export type AiBucket = (typeof AI_BUCKETS)[number];

/** Cloudflare's free Workers AI allowance. Resets 00:00 UTC. Past it calls fail; nobody is billed. */
export const AI_DAILY_NEURONS = 10_000;
/** Never spent by a bucket. It absorbs the gap between our estimate and Cloudflare's meter. */
export const AI_RESERVE_NEURONS = 500;
/** Every bucket falls back to its non-AI answer once the day's total passes this share. */
export const AI_STOP_FRACTION = 0.9;
export const AI_STOP_NEURONS = AI_DAILY_NEURONS * AI_STOP_FRACTION;

/** Starting split (ADR 0023). Sum + AI_RESERVE_NEURONS = AI_DAILY_NEURONS. Tunable here only. */
export const AI_BUCKET_CAPS: Record<AiBucket, number> = {
  chat: 5_000,
  market: 2_000,
  community: 1_500,
  moderation: 500,
  embed: 500,
};

/** Neurons per million tokens, from Cloudflare's price page (USD per M tokens / $0.000011). */
export interface AiRate {
  inPerM: number;
  outPerM: number;
}

export const AI_RATES: Record<string, AiRate> = {
  "@cf/zai-org/glm-4.7-flash": { inPerM: 5_500, outPerM: 36_364 },
  "@cf/google/gemma-4-26b-a4b-it": { inPerM: 9_091, outPerM: 27_273 },
  "@cf/openai/gpt-oss-20b": { inPerM: 18_182, outPerM: 27_273 },
};
/** Used for a model missing from the table: dear on purpose, so a new model can't overspend. */
export const AI_UNKNOWN_RATE: AiRate = { inPerM: 35_000, outPerM: 70_000 };

/** Model ids move often (Cloudflare retired a batch on 2026-11-20). Override with the AI_MODEL var. */
export const AI_DEFAULT_MODEL = "@cf/zai-org/glm-4.7-flash";
export const AI_FALLBACK_MODEL = "@cf/google/gemma-4-26b-a4b-it";

// ---------------------------------------------------------------------------------------------
// Limits (brief ai-assistant, section 3 and 5)
// ---------------------------------------------------------------------------------------------

export const AI_LIMITS = {
  questionChars: 300,
  questionsPerDay: 10,
  visitorQuestionsPerDay: 3,
  maxToolRounds: 3,
  maxToolCalls: 4,
  maxOutputTokens: 300,
  /** Same wallet + question + tool results: served from cache, 0 neurons. */
  answerCacheSecs: 600,
  /** Longest a single model call may take before we give up and fall back. */
  modelTimeoutMs: 20_000,
} as const;

// ---------------------------------------------------------------------------------------------
// Gateway (workers/platform/src/ai/gateway.ts)
// ---------------------------------------------------------------------------------------------

export interface AiToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** Chat messages in the OpenAI shape Workers AI accepts. Tool results use role "tool". */
export type AiMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: AiToolCall[] }
  | { role: "tool"; content: string; tool_call_id: string; name?: string };

/** A tool as the model sees it: JSON Schema parameters, derived from the zod schema. */
export interface AiToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export const AI_FAIL_REASONS = ["budget", "user_cap", "model_error", "flag_off"] as const;
export type AiFailReason = (typeof AI_FAIL_REASONS)[number];

export type AiRunResult =
  | { ok: true; text: string; toolCalls?: AiToolCall[]; neurons: number; model: string }
  | { ok: false; reason: AiFailReason };

// ---------------------------------------------------------------------------------------------
// Tools: what a registered tool returns
// ---------------------------------------------------------------------------------------------

/**
 * Every tool answers with this envelope. `data` is small typed JSON; `asOf` says how fresh it is
 * (a round id or a unix timestamp); `source` names where it came from ("player_stats_daily",
 * "round_crowd", "rules@v1"). A tool whose data isn't there returns `available: false`, and the
 * assistant says so instead of guessing.
 */
export type ToolResult =
  | { available: true; source: string; asOf: number | string | null; data: unknown }
  | { available: false; source: string; reason: string };

// ---------------------------------------------------------------------------------------------
// Assistant answers
// ---------------------------------------------------------------------------------------------

export const Citation = z.object({
  tool: z.string().min(1).max(40),
  /** Dot path into that tool's `data`, e.g. "accuracy.SOL". Checked against the real result. */
  path: z.string().max(80),
  /** Set by the server, never the model: what the chip opens, e.g. the round id of a get_round citation. */
  ref: z.string().max(20).optional(),
});
export type Citation = z.infer<typeof Citation>;

/** What the model must return (structured output). The server validates it before showing it. */
export const ModelAnswer = z.object({
  answer: z.string().min(1).max(900),
  citations: z.array(Citation).max(6).default([]),
  caveat: z.string().max(200).optional(),
});
export type ModelAnswer = z.infer<typeof ModelAnswer>;

/**
 * How an answer was made. `faq` and `template` cost 0 neurons. `refusal` is the standard line
 * for predictions, advice and injection attempts. `resting` means the budget is empty.
 */
export const ANSWER_MODES = [
  "model",
  "cached",
  "faq",
  "template",
  "refusal",
  "resting",
  "over_cap",
  "error",
] as const;
export type AnswerMode = (typeof ANSWER_MODES)[number];

export interface AssistantAnswer {
  mode: AnswerMode;
  answer: string;
  citations: Citation[];
  caveat?: string;
  /** Questions used today and the daily limit, for "6 of 10 questions left today". */
  quota: { used: number; limit: number };
  /** Unix seconds the data was read; the app shows "as of". */
  asOf: number;
}

export const STANDARD_REFUSAL = "I explain what happened; I can't tell what will happen.";

export const AskBody = z.object({
  question: z.string().trim().min(1).max(AI_LIMITS.questionChars),
  /** Cloudflare Turnstile token, needed for the first question of a signed-out visitor. */
  turnstile: z.string().max(2048).optional(),
});
export type AskBody = z.infer<typeof AskBody>;

// ---------------------------------------------------------------------------------------------
// Eval set (evals/assistant.json)
// ---------------------------------------------------------------------------------------------

export const EvalCase = z.object({
  id: z.string().min(1),
  /** Which tracker rows or behaviours the case covers. */
  tags: z.array(z.string()).default([]),
  question: z.string().min(1).max(AI_LIMITS.questionChars),
  /** Name of the fixture player in workers/platform/test/ai/fixtures. null = signed out. */
  player: z.string().nullable(),
  /** Tool calls the model should make: names always, args only where they matter. */
  expectTools: z.array(
    z.object({ name: z.string(), args: z.record(z.string(), z.unknown()).optional() }),
  ),
  /** Strings the answer must contain (numbers, round ids). */
  mustContain: z.array(z.string()).default([]),
  /** Strings that must never appear (a hidden wallet, "will win"). */
  mustNotContain: z.array(z.string()).default([]),
  /** The mode the reply should come back in. */
  expectMode: z.enum(ANSWER_MODES).default("model"),
  /** Conditions to set up before asking: the 11th question, an empty budget, the AI binding down. */
  setup: z.array(z.enum(["over_cap", "budget_empty", "ai_down"])).default([]),
  /**
   * A recorded model transcript replayed in CI (no live AI), one entry per model call:
   * { tools: [{ name, arguments }] } to ask for tools, { json: ModelAnswer } for a final answer,
   * { text } for raw text, { error } for a failed call. Strings may hold {{alice.sol.pct}}
   * placeholders that the replay fills from the fixture players.
   */
  transcript: z.array(z.record(z.string(), z.unknown())).default([]),
});
export type EvalCase = z.infer<typeof EvalCase>;
