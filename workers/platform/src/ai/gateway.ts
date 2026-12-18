// Owned by workstream: ai-assistant. The ONE place that calls Workers AI (ADR 0023).
// The assistant, the market and community summaries, the moderation classifier and embeddings all
// go through runAi(), so they all share one budget, one kill switch, one timeout and one parser.
// runAi() never throws: every failure is a reason the caller turns into its non-AI answer.
import {
  AI_DEFAULT_MODEL,
  AI_FALLBACK_MODEL,
  AI_LIMITS,
  type AiBucket,
  type AiMessage,
  type AiRunResult,
  type AiToolCall,
  type AiToolSpec,
} from "@safecrack/shared/ai";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import {
  estimateNeurons,
  estimateTokens,
  neuronsFor,
  settleNeurons,
  spendNeurons,
  spendUserQuestion,
} from "./budget";

export interface RunAiInput {
  bucket: AiBucket;
  /** Defaults to env.AI_MODEL, then AI_DEFAULT_MODEL. */
  model?: string;
  messages: AiMessage[];
  tools?: AiToolSpec[];
  /** Hard ceiling for this call; a bigger estimate is refused as "budget" before anything is spent. */
  maxNeurons: number;
  /** Output allowance per call, default AI_LIMITS.maxOutputTokens. */
  maxTokens?: number;
  /** Ask for JSON only (the assistant's structured answer). */
  json?: boolean;
  /**
   * Count one question against a wallet's daily cap before the call. Pass it on the FIRST model
   * round of a question only; later tool rounds of the same question must omit it.
   */
  user?: { wallet: string; perDay: number };
}

const truthy = (v: string | undefined) => v === "on" || v === "1" || v === "true";

/** Binding shape we rely on. Typed loosely: Workers AI's TS types change with each model. */
type AiRun = (model: string, input: Record<string, unknown>) => Promise<unknown>;

function inputChars(messages: AiMessage[], tools?: AiToolSpec[]): number {
  let n = tools ? JSON.stringify(tools).length : 0;
  for (const m of messages)
    n +=
      m.content.length +
      ("tool_calls" in m && m.tool_calls ? JSON.stringify(m.tool_calls).length : 0);
  return n;
}

export interface ParsedModelOutput {
  text: string;
  toolCalls: AiToolCall[];
  inputTokens: number | null;
  outputTokens: number | null;
}

function parseArgs(v: unknown): Record<string, unknown> {
  if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  if (typeof v === "string") {
    try {
      const p = JSON.parse(v);
      if (p && typeof p === "object" && !Array.isArray(p)) return p as Record<string, unknown>;
    } catch {
      /* fall through */
    }
  }
  return {};
}

/**
 * Workers AI answers in two shapes depending on the model: the OpenAI chat shape
 * (`choices[0].message`) or the older `{ response, tool_calls, usage }`. Accept both.
 */
export function parseModelOutput(raw: unknown): ParsedModelOutput | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const usage = (r.usage ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const inputTokens = num(usage.prompt_tokens) ?? num(usage.input_tokens);
  const outputTokens = num(usage.completion_tokens) ?? num(usage.output_tokens);

  let text = "";
  let rawCalls: unknown[] = [];
  const choice = Array.isArray(r.choices)
    ? (r.choices[0] as Record<string, unknown> | undefined)
    : undefined;
  if (choice) {
    const msg = (choice.message ?? {}) as Record<string, unknown>;
    if (typeof msg.content === "string") text = msg.content;
    if (Array.isArray(msg.tool_calls)) rawCalls = msg.tool_calls;
  } else {
    if (typeof r.response === "string") text = r.response;
    else if (r.response && typeof r.response === "object") text = JSON.stringify(r.response);
    if (Array.isArray(r.tool_calls)) rawCalls = r.tool_calls;
  }
  const toolCalls: AiToolCall[] = [];
  rawCalls.forEach((c, i) => {
    const o = c as Record<string, unknown>;
    const fn = (o.function ?? o) as Record<string, unknown>;
    if (typeof fn.name !== "string") return;
    toolCalls.push({
      id: typeof o.id === "string" && o.id ? o.id : `call_${i}`,
      name: fn.name,
      arguments: parseArgs(fn.arguments),
    });
  });
  if (!text && toolCalls.length === 0) return null;
  return { text, toolCalls, inputTokens, outputTokens };
}

// 410 Gone / error 5028 is how Cloudflare answers a retired model.
const MODEL_GONE = /\b(410|5028)\b|deprecated|no such model|model not found/i;

async function callOnce(
  run: AiRun,
  model: string,
  input: RunAiInput,
  maxTokens: number,
): Promise<ParsedModelOutput> {
  const body: Record<string, unknown> = {
    messages: input.messages,
    max_tokens: maxTokens,
    temperature: 0.2,
  };
  if (input.tools?.length) {
    body.tools = input.tools.map((t) => ({ type: "function", function: t }));
    body.tool_choice = "auto";
  }
  if (input.json) body.response_format = { type: "json_object" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error("model timeout")), AI_LIMITS.modelTimeoutMs);
  });
  try {
    const raw = await Promise.race([run(model, body), timeout]);
    const parsed = parseModelOutput(raw);
    if (!parsed) throw new Error("empty model output");
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One model call, charged to `bucket`. Order: kill switch, optional per-user cap, estimate and
 * reserve neurons, call (one retry on the fallback model if the model was retired), settle to the
 * real usage. Never throws.
 */
export async function runAi(env: Env, input: RunAiInput): Promise<AiRunResult> {
  try {
    const run = env.AI ? (env.AI.run.bind(env.AI) as unknown as AiRun) : null;
    if (!run || truthy(env.AI_DISABLED)) return { ok: false, reason: "flag_off" };

    const model = input.model ?? env.AI_MODEL ?? AI_DEFAULT_MODEL;
    const maxTokens = input.maxTokens ?? AI_LIMITS.maxOutputTokens;
    const chars = inputChars(input.messages, input.tools);
    const estimate = estimateNeurons(model, chars, maxTokens);
    if (estimate > input.maxNeurons) return { ok: false, reason: "budget" };

    if (input.user) {
      const n = await spendUserQuestion(env, input.user.wallet, input.user.perDay);
      if (n === null) return { ok: false, reason: "user_cap" };
    }
    if (!(await spendNeurons(env, input.bucket, estimate))) return { ok: false, reason: "budget" };

    let used = model;
    let out: ParsedModelOutput | null = null;
    let err: unknown;
    try {
      out = await callOnce(run, used, input, maxTokens);
    } catch (e) {
      err = e;
      if (MODEL_GONE.test(String(e)) && used !== AI_FALLBACK_MODEL) {
        used = AI_FALLBACK_MODEL;
        try {
          out = await callOnce(run, used, input, maxTokens);
          err = undefined;
        } catch (e2) {
          err = e2;
        }
      }
    }
    if (!out) {
      await settleNeurons(env, input.bucket, estimate, 0);
      log("warn", "ai model call failed", {
        bucket: input.bucket,
        model: used,
        error: String(err).slice(0, 200),
      });
      return { ok: false, reason: "model_error" };
    }
    const inTok = out.inputTokens ?? estimateTokens(chars);
    const outTok = out.outputTokens ?? estimateTokens(out.text.length);
    const neurons = neuronsFor(used, inTok, outTok);
    await settleNeurons(env, input.bucket, estimate, neurons);
    log("info", "ai call", {
      bucket: input.bucket,
      model: used,
      neurons,
      inTok,
      outTok,
      tools: out.toolCalls.map((c) => c.name),
    });
    return {
      ok: true,
      text: out.text,
      ...(out.toolCalls.length ? { toolCalls: out.toolCalls } : {}),
      neurons,
      model: used,
    };
  } catch (e) {
    log("error", "runAi crashed", { error: String(e).slice(0, 200) });
    return { ok: false, reason: "model_error" };
  }
}
