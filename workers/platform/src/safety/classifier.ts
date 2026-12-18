// Owned by workstream: moderation. The automated-moderation hook (F5.8.13).
// heuristicClassifier runs on every check. A Wave 5 Workers AI classifier registers with
// registerAiClassifier() and runs when MODERATION_CLASSIFIER=ai. Its score may raise a verdict to
// "hold" but never to "block" (no auto-ban from a model), its calls are capped by a daily budget,
// and any failure or an empty budget falls back to the heuristic alone.
import { type CheckKind, SAFETY_THRESHOLDS, type ScopeRef } from "@safecrack/shared/safety";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import { spendBudget } from "../lib/rate-limit";
import { type HeuristicContext, scoreText } from "./heuristics";

export interface ClassifierInput {
  text: string;
  kind: CheckKind;
  scope: ScopeRef;
}

export interface ClassifierResult {
  /** 0 to 1. */
  score: number;
  labels: string[];
}

export interface ContentClassifier {
  name: string;
  /**
   * Optional. Asked before the daily budget is spent: false skips the model for this text, so a
   * clearly fine (or clearly bad) message never costs a call. `base` is the heuristic score.
   */
  wants?(input: ClassifierInput, ctx: HeuristicContext, base: ClassifierResult): boolean;
  classify(env: Env, input: ClassifierInput, ctx: HeuristicContext): Promise<ClassifierResult>;
}

export const heuristicClassifier: ContentClassifier = {
  name: "heuristic",
  classify: async (_env, input, ctx) => scoreText(input.text, ctx),
};

/**
 * Workers AI free plan: 10,000 neurons a day for everything (assistant, summaries, moderation).
 * Moderation may use 3,000 of them.
 */
export const AI_NEURONS_PER_DAY = 3_000;
/**
 * Llama Guard 3 8B: 44,003 neurons per million input tokens. A message plus the model's prompt
 * wrapper is roughly 300–450 tokens, so budget 20 per call (docs/research/spam-and-bot-heuristics.md).
 * Re-measure from the response's `usage` once Wave 5 turns it on.
 */
export const AI_NEURONS_PER_CALL = 20;
export const AI_CALLS_PER_DAY = Math.floor(AI_NEURONS_PER_DAY / AI_NEURONS_PER_CALL);
/** The highest score a model alone can produce: just under "block". */
export const AI_MAX_SCORE = SAFETY_THRESHOLDS.block - 0.01;

let aiClassifier: ContentClassifier | null = null;
/** Once the daily budget answers "spent", skip the budget's Durable Object hit until it resets. */
let exhaustedUntil = 0;

export function registerAiClassifier(c: ContentClassifier | null): void {
  aiClassifier = c;
  exhaustedUntil = 0;
}

/** Heuristic result, raised (never lowered, never past hold) by the AI classifier when enabled. */
export async function classify(
  env: Env,
  input: ClassifierInput,
  ctx: HeuristicContext,
): Promise<ClassifierResult> {
  const base = await heuristicClassifier.classify(env, input, ctx);
  if (env.MODERATION_CLASSIFIER !== "ai" || !aiClassifier) return base;
  if (base.score >= SAFETY_THRESHOLDS.block) return base;
  if (Date.now() < exhaustedUntil) return base;
  if (aiClassifier.wants && !aiClassifier.wants(input, ctx, base)) return base;
  try {
    try {
      await spendBudget(env, "moderation-ai", AI_CALLS_PER_DAY);
    } catch (err) {
      const retryAfter = (err as ApiException).details as { retryAfter?: number } | undefined;
      if (err instanceof ApiException && retryAfter?.retryAfter) {
        exhaustedUntil = Date.now() + retryAfter.retryAfter * 1000;
      }
      throw err;
    }
    const ai = await aiClassifier.classify(env, input, ctx);
    const aiScore = Math.min(Math.max(0, Number(ai.score) || 0), AI_MAX_SCORE);
    if (aiScore <= base.score) return base;
    return { score: aiScore, labels: [...new Set([...base.labels, ...ai.labels, "classifier"])] };
  } catch (err) {
    log("warn", "safety.classifier_fallback", { classifier: aiClassifier.name, err: String(err) });
    return base;
  }
}
