// Owned by workstream: ai-market-community. The community AI job (`ai-community` in jobs.ts).
//
// Cron budget (shared by every job in one invocation; ADR 0026): at most 5 subrequests and 8 D1
// calls a tick, and the tick does ONE thing, in this order:
//   1. a public, live community has no digest for today -> find it (1 D1), read its day (1 D1),
//      at most one model call (the gateway's reserve and settle are 2 D1, 1 fetch), store the
//      digest and its top terms in one batch (1 D1). 5 D1 calls and 1 fetch at the most.
//   2. today's public discussion topics are missing -> read (1 D1 for the pick, 1 for the posts),
//      store the terms (1 D1). 3 D1 calls, no model.
// Nothing to do costs 2 D1 calls (one batch). Flag off returns before any call.
import type { Job } from "../jobs";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { loadCommunityInput, loadPublicInput, storeDigest, writeDigest } from "./digest";
import { topicStatements } from "./topics";

export const communityAiOn = (env: Pick<Env, "FEATURE_AI_COMMUNITY">) =>
  env.FEATURE_AI_COMMUNITY === "on";

/** A community with no activity in the last day has nothing to digest. */
const ACTIVE_WITHIN_SECS = 86_400;

export interface CommunityTick {
  did: "none" | "digest" | "topics";
}

export async function runCommunityTick(env: Env, now: number): Promise<CommunityTick> {
  const day = new Date(now * 1000).toISOString().slice(0, 10);
  const [pickRes, publicRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT c.id AS id FROM communities c
       WHERE c.visibility = 'public' AND c.archived_at IS NULL AND c.last_active_at >= ?2
         AND NOT EXISTS (SELECT 1 FROM ai_digests d WHERE d.scope = 'community:' || c.id AND d.day = ?1)
       ORDER BY c.last_active_at DESC LIMIT 1`,
    ).bind(day, now - ACTIVE_WITHIN_SECS),
    env.DB.prepare(`SELECT 1 AS done FROM ai_job_state WHERE name = 'topics:public' AND value = ?1`).bind(day),
  ]);

  const id = (pickRes?.results?.[0] as { id: string } | undefined)?.id;
  if (id) {
    const input = await loadCommunityInput(env, id, now);
    const result = await writeDigest(env, input);
    await env.DB.batch([
      storeDigest(env, input, result, day, now),
      ...topicStatements(env, input.scope, day, input.all, 2),
    ]);
    log("info", "aicommunity.digest", { source: result.source, posts: input.posts });
    return { did: "digest" };
  }

  if (!publicRes?.results?.length) {
    const input = await loadPublicInput(env, now);
    await env.DB.batch([
      ...topicStatements(env, "public", day, input.all, 3),
      // A quiet day has no rows to show it was done, so the job records it here.
      env.DB.prepare(
        `INSERT INTO ai_job_state (name, value, updated_at) VALUES ('topics:public', ?1, ?2)
         ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).bind(day, now),
    ]);
    return { did: "topics" };
  }
  return { did: "none" };
}

export const aiCommunityJob: Job = {
  name: "ai-community",
  async run(env, _ctx, scheduledTime) {
    if (!communityAiOn(env)) return;
    await runCommunityTick(env, Math.floor(scheduledTime / 1000));
  },
};
