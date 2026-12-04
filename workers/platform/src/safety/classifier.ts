// Owned by workstream: moderation. The automated-moderation hook (F5.8.13).
// heuristicClassifier runs on every check. A Wave 5 Workers AI classifier registers with
// registerAiClassifier() and runs when MODERATION_CLASSIFIER=ai. Its score may raise a verdict to
// "hold" but never to "block" (no auto-ban from a model), its calls are capped by a daily budget,
// and any failure or an empty budget falls back to the heuristic alone.
import { type CheckKind, SAFETY_THRESHOLDS, type ScopeRef } from "@safecrack/shared/safety";
import type { Env } from "../lib/env";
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
  classify(env: Env, input: ClassifierInput, ctx: HeuristicContext): Promise<ClassifierResult>;
}

export const heuristicClassifier: ContentClassifier = {
  name: "heuristic",
  classify: async (_env, input, ctx) => scoreText(input.text, ctx),
};

/**
 * Workers AI free plan: 10,000 neurons a day for everything (assistant, summaries, moderation).
 * Moderation may use 3,000 of them; a small text-classification call costs about 10.
 */
export const AI_NEURONS_PER_DAY = 3_000;
export const AI_NEURONS_PER_CALL = 10;
export const AI_CALLS_PER_DAY = Math.floor(AI_NEURONS_PER_DAY / AI_NEURONS_PER_CALL);
/** The highest score a model alone can produce: just under "block". */
export const AI_MAX_SCORE = SAFETY_THRESHOLDS.block - 0.01;

let aiClassifier: ContentClassifier | null = null;

export function registerAiClassifier(c: ContentClassifier | null): void {
  aiClassifier = c;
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
  try {
    await spendBudget(env, "moderation-ai", AI_CALLS_PER_DAY);
    const ai = await aiClassifier.classify(env, input, ctx);
    const aiScore = Math.min(Math.max(0, Number(ai.score) || 0), AI_MAX_SCORE);
    if (aiScore <= base.score) return base;
    return { score: aiScore, labels: [...base.labels, "classifier"] };
  } catch (err) {
    log("warn", "safety.classifier_fallback", { classifier: aiClassifier.name, err: String(err) });
    return base;
  }
}
