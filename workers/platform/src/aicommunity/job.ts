// Owned by workstream: ai-market-community. The community AI job (`ai-community` in jobs.ts).
//
// Cron budget (shared by every job in one invocation; ADR 0026): at most 5 subrequests and 8 D1
// calls a tick, and the tick does ONE thing, in this order:
//   1. a public, live community has no digest for today -> find it (1 D1), read its day (1 D1),
//      at most one model call (the gateway's reserve and settle are 2 D1, 1 fetch), store the
//      digest and its top terms in one batch (1 D1). 5 D1 calls and 1 fetch at the most.
//   2. today's public discussion topics are missing -> read (1 D1 for the pick, 1 for the posts),
//      store the terms (1 D1). 3 D1 calls, no model.
//   3. today's top three public terms have no name -> one model call (gateway 2 D1, 1 fetch) and
//      one write batch. 3 D1 calls beyond the shared read. Tried once a day.
//   4. new public posts and the Vectorize index is bound -> one batch of at most 10 (1 D1 read in
//      the shared batch, the gateway's reserve and settle 2 D1, 1 model call, 1 Vectorize upsert,
//      1 D1 write). 4 D1 calls, 2 subrequests.
//   5. otherwise, with the index bound, sweep one page of indexed posts for ones that were held,
//      deleted or removed (2 D1 calls, at most 1 Vectorize call).
// Nothing to do costs 1 D1 call (one batch), 3 with the index bound. Flag off returns before any
// call.
import type { Job } from "../jobs";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { loadCommunityInput, loadPublicInput, storeDigest, writeDigest } from "./digest";
import {
  EMBED_BATCH,
  EMBED_REST_KEY,
  EMBED_SQL,
  type EmbedRow,
  embedBatch,
  sweepIndex,
} from "./embed";
import {
  nameTopics,
  TOPICS_REST_KEY,
  topicStatements,
  UNNAMED_SQL,
  type UnnamedTerm,
} from "./topics";

export const communityAiOn = (env: Pick<Env, "FEATURE_AI_COMMUNITY">) =>
  env.FEATURE_AI_COMMUNITY === "on";

/** A community with no activity in the last day has nothing to digest. */
const ACTIVE_WITHIN_SECS = 86_400;

export interface CommunityTick {
  did: "none" | "digest" | "topics" | "named" | "embed" | "sweep";
}

export async function runCommunityTick(env: Env, now: number): Promise<CommunityTick> {
  const day = new Date(now * 1000).toISOString().slice(0, 10);
  const [pickRes, publicRes, namesRes, restRes, embedRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT c.id AS id FROM communities c
       WHERE c.visibility = 'public' AND c.archived_at IS NULL AND c.last_active_at >= ?2
         AND NOT EXISTS (SELECT 1 FROM ai_digests d WHERE d.scope = 'community:' || c.id AND d.day = ?1)
       ORDER BY c.last_active_at DESC LIMIT 1`,
    ).bind(day, now - ACTIVE_WITHIN_SECS),
    env.DB.prepare(
      `SELECT 1 AS done FROM ai_job_state WHERE name = 'topics:public' AND value = ?1`,
    ).bind(day),
    env.DB.prepare(UNNAMED_SQL).bind(day),
    // A model that said "budget" parks naming and embedding for a while (one row each).
    env.DB.prepare(`SELECT name, value FROM ai_job_state WHERE name IN (?1, ?2)`).bind(
      TOPICS_REST_KEY,
      EMBED_REST_KEY,
    ),
    // Without the index there is nothing to embed; the read is skipped, not the batch.
    env.VECTORIZE
      ? env.DB.prepare(EMBED_SQL).bind(now, EMBED_BATCH)
      : env.DB.prepare(`SELECT 1 WHERE 0`),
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

  const resting = new Set(
    ((restRes?.results ?? []) as unknown as { name: string; value: string }[])
      .filter((r) => Number(r.value) > now)
      .map((r) => r.name),
  );

  // One model call per tick at most: whichever of these tries ends the tick.
  const unnamed = (namesRes?.results ?? []) as unknown as UnnamedTerm[];
  if (unnamed.length && !resting.has(TOPICS_REST_KEY)) {
    await nameTopics(env, unnamed, day, now);
    return { did: "named" };
  }

  const rows = (embedRes?.results ?? []) as unknown as EmbedRow[];
  if (rows.length) {
    if (resting.has(EMBED_REST_KEY)) return { did: "none" };
    return { did: (await embedBatch(env, rows, now)) > 0 ? "embed" : "none" };
  }
  if (env.VECTORIZE) {
    await sweepIndex(env, now);
    return { did: "sweep" };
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
