// Owned by workstream: ai-market-community. "Ask the discussions" (F7.4.07, ADR 0026 decision 7).
// This is the only reader path that can start a model call, so it is capped per player (20 a day)
// and for everyone (1,500 a day, inside Vectorize's free query allowance), and it always has a
// keyword answer to fall back on. What comes back is never the index's word for it: Vectorize only
// supplies ids, then every post is re-read from D1 and checked for this viewer.
import { ASK_SEARCH_PER_DAY, type AskSearchBody, type AskSearchResponse } from "@safecrack/shared";
import { postsByIds } from "../discussions";
import { searchPosts } from "../discussions/feed";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { rateLimit, spendBudget } from "../lib/rate-limit";
import { aiDeps } from "../aimarket/gateway";
import { EMBED_DIMENSIONS } from "./embed";

export const SEARCH_TOP_K = 20;
export const GLOBAL_SEARCHES_PER_DAY = 1_500;
const QUESTION_MAX_NEURONS = 2;

interface VectorizeQuery {
  query(
    vector: number[],
    opts: { topK: number; returnMetadata?: "none" | "indexed" | "all" },
  ): Promise<{ matches: { id: string; score: number }[] }>;
}

/** Ids from the index, best first; null when the semantic path is not available right now. */
async function semanticIds(env: Env, question: string): Promise<string[] | null> {
  const index = env.VECTORIZE as unknown as VectorizeQuery | undefined;
  if (!index) return null;
  try {
    await spendBudget(env, "ask-search", GLOBAL_SEARCHES_PER_DAY);
  } catch {
    return null;
  }
  try {
    const res = await aiDeps.embed(env, {
      bucket: "embed",
      texts: [question],
      maxNeurons: QUESTION_MAX_NEURONS,
    });
    const vector = res.ok ? res.vectors[0] : undefined;
    if (!vector || vector.length !== EMBED_DIMENSIONS) return null;
    const found = await index.query(vector, { topK: SEARCH_TOP_K, returnMetadata: "none" });
    return found.matches.map((m) => m.id);
  } catch (err) {
    log("warn", "aicommunity.search_failed", { err: String(err) });
    return null;
  }
}

export async function askSearch(
  env: Env,
  viewer: string,
  body: AskSearchBody,
): Promise<AskSearchResponse> {
  const limit = await rateLimit(
    env,
    `ask-search:${viewer}`,
    ASK_SEARCH_PER_DAY,
    86_400,
    `You've used today's ${ASK_SEARCH_PER_DAY} searches`,
  );
  const ids = await semanticIds(env, body.q);
  if (ids) {
    const items = await postsByIds(env, ids, viewer);
    if (items.length) return { mode: "semantic", items, remaining: limit.remaining };
  }
  const found = await searchPosts(env, body.q, viewer, undefined);
  return { mode: "keyword", items: found.items, remaining: limit.remaining };
}
