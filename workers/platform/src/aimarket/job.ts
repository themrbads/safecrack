// Owned by workstream: ai-market-community. The market brief job (`ai-market` in jobs.ts).
//
// Cron budget (shared by every job in one invocation; ADR 0026): at most 1 external fetch
// (CoinGecko) and 4 D1 calls per tick, and the tick does ONE of these things, in this order:
//   1. a vault settled and has no brief yet -> read facts (1 D1 batch), write both template rows
//      (1 D1 batch). With the read of "what is there to do" that is 3 D1 calls, 0 fetches.
//   2. a daily history fetch is due -> 1 fetch, 1 D1 batch to store it. 2 D1 calls in all.
//   3. (AI upgrade of a template row: added with the gateway, at most 1 model call and 4 D1 calls.)
// Nothing to do costs 1 D1 call. Flag off returns before any call.
import { type MarketAsset, MARKET_ASSETS } from "@safecrack/shared";
import type { Job } from "../jobs";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { type AnchorRound, loadFacts } from "./facts";
import { fetchCloses, historyDue, markHistoryFailed, storeCloses } from "./history";
import { writeTemplates } from "./store";

/** A settled vault older than this never gets a brief (the job was down; don't flood D1). */
export const BRIEF_WINDOW_SECS = 6 * 3600;
export const marketOn = (env: Pick<Env, "FEATURE_AI_MARKET">) => env.FEATURE_AI_MARKET === "on";

export interface TickResult {
  did: "none" | "templates" | "history";
}

export async function runMarketTick(env: Env, now: number): Promise<TickResult> {
  const [roundRes, stateRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT rc.round AS round, rc.round_id AS roundId, rc.lock_ts AS lockTs
       FROM round_crowd rc
       WHERE rc.mode = 'classic' AND rc.state = 1 AND rc.lock_ts >= ?1
         AND EXISTS (SELECT 1 FROM price_snapshots ps
                     WHERE ps.round = rc.round AND ps.phase = 1 AND ps.feed = 0)
         AND NOT EXISTS (SELECT 1 FROM market_summaries ms
                         WHERE ms.round = rc.round AND ms.asset = 'SOL')
       ORDER BY rc.lock_ts DESC LIMIT 1`,
    ).bind(now - BRIEF_WINDOW_SECS),
    env.DB.prepare(`SELECT name, value, updated_at FROM ai_job_state WHERE name LIKE 'history%'`),
  ]);

  const anchor = (roundRes?.results?.[0] ?? null) as AnchorRound | null;
  if (anchor) {
    const facts = await loadFacts(env, anchor, MARKET_ASSETS);
    const written = await writeTemplates(env, anchor, facts, now);
    log("info", "aimarket.templates", { roundId: anchor.roundId, written });
    return { did: "templates" };
  }

  const state = new Map(
    ((stateRes?.results ?? []) as { name: string; value: string; updated_at: number }[]).map(
      (r) => [r.name, r] as const,
    ),
  );
  const due = MARKET_ASSETS.find((a: MarketAsset) => historyDue(state, a, now));
  if (due) {
    const closes = await fetchCloses(env, due);
    if (closes) await storeCloses(env, due, closes, now);
    else await markHistoryFailed(env, due, now);
    return { did: "history" };
  }
  return { did: "none" };
}

export const aiMarketJob: Job = {
  name: "ai-market",
  async run(env, _ctx, scheduledTime) {
    if (!marketOn(env)) return;
    await runMarketTick(env, Math.floor(scheduledTime / 1000));
  },
};
