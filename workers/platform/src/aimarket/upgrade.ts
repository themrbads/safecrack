// Owned by workstream: ai-market-community. The AI upgrade of a template brief (ADR 0026,
// decision 3). Which rounds may get one is decided in SQL (`UPGRADE_SQL`): big moves first, then
// the hourly vault, newest first, at most `AI_BRIEFS_PER_DAY` a day. The model gets the stored
// facts JSON and nothing else; `validateBrief` decides whether its words replace the template.
import { type MarketFacts, MARKET_DISCLAIMER } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { aiDeps } from "./gateway";
import { parseJsonObject, validateBrief } from "./validate";

/** At most this many AI briefs a day (about 540 neurons at ~9 each; the gateway ledger is the real stop). */
export const AI_BRIEFS_PER_DAY = 60;
/** Ceiling for one brief call; a bigger estimate is refused before anything is spent. */
export const BRIEF_MAX_NEURONS = 40;
/** A budget "no" parks the whole job for this long: one write per 15 minutes, not one per vault. */
export const REST_SECS = 900;
/** A model error or a rejected text retries after this, three times at most. */
export const RETRY_SECS = 600;
export const MAX_ATTEMPTS = 3;
/** Only vaults this recent are worth an AI brief. */
export const UPGRADE_WINDOW_SECS = 3 * 3600;
export const REST_KEY = "market:rest";

/** Params: 1 now, 2 oldest lock_ts, 3 start of the day window, 4 cap. */
export const UPGRADE_SQL = `SELECT asset, round, lock_ts AS lockTs, facts_json AS factsJson
  FROM market_summaries
  WHERE source = 'template' AND tier IN ('big', 'hourly') AND attempts < ${MAX_ATTEMPTS}
    AND next_try_at <= ?1 AND lock_ts >= ?2
    AND (SELECT COUNT(*) FROM market_summaries WHERE source = 'ai' AND lock_ts >= ?3) < ?4
  ORDER BY CASE tier WHEN 'big' THEN 0 ELSE 1 END, lock_ts DESC LIMIT 1`;

export interface UpgradeCandidate {
  asset: string;
  round: string;
  lockTs: number;
  factsJson: string;
}

export function upgradeParams(now: number): unknown[] {
  return [now, now - UPGRADE_WINDOW_SECS, now - 86_400, AI_BRIEFS_PER_DAY];
}

const SYSTEM = `You write a short market brief for a prediction game. You get a JSON object of facts.
Rules:
- Use only numbers that appear in the JSON. Never add, estimate or convert numbers.
- Describe the past. Never predict, advise or say what will happen. No "will", "expect", "likely", "buy", "sell".
- No links, no names, no handles.
Reply with JSON only: {"headline": string (max 120 chars), "bullets": [up to 3 short strings], "volatility": "calm" | "normal" | "wild", "caveat": string}.`;

export function briefMessages(facts: MarketFacts) {
  return [
    { role: "system" as const, content: SYSTEM },
    { role: "user" as const, content: `Facts:\n${JSON.stringify(facts)}` },
  ];
}

export type UpgradeOutcome = "upgraded" | "rested" | "retry" | "gone";

/**
 * Try to turn one template into an AI brief. D1 calls: 1 (the write) plus the gateway's own.
 * Never throws for a model or budget problem: the template simply stays.
 */
export async function upgradeBrief(
  env: Env,
  c: UpgradeCandidate,
  now: number,
): Promise<UpgradeOutcome> {
  let facts: MarketFacts;
  try {
    facts = JSON.parse(c.factsJson) as MarketFacts;
  } catch {
    await markAttempt(env, c, now, MAX_ATTEMPTS);
    return "gone";
  }
  const res = await aiDeps.runAi(env, {
    bucket: "market",
    messages: briefMessages(facts),
    maxNeurons: BRIEF_MAX_NEURONS,
    maxTokens: 300,
    json: true,
  });
  if (!res.ok) {
    if (res.reason === "model_error") {
      await markAttempt(env, c, now, 1);
      return "retry";
    }
    // Budget empty, per-user cap or the gateway is off: stop trying for a while, in one row.
    await env.DB.prepare(
      `INSERT INTO ai_job_state (name, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
      .bind(REST_KEY, String(now + REST_SECS), now)
      .run();
    return "rested";
  }
  const check = validateBrief(parseJsonObject(res.text), facts);
  if (!check.ok) {
    log("info", "aimarket.rejected", { asset: c.asset, reason: check.reason });
    await markAttempt(env, c, now, 1);
    return "retry";
  }
  const text = { ...check.text, caveat: MARKET_DISCLAIMER };
  await env.DB.prepare(
    `UPDATE market_summaries SET source = 'ai', text_json = ?3, model = ?4, neurons = ?5,
       upgraded_at = ?6
     WHERE asset = ?1 AND round = ?2 AND source = 'template'`,
  )
    .bind(c.asset, c.round, JSON.stringify(text), res.model, res.neurons, now)
    .run();
  return "upgraded";
}

async function markAttempt(
  env: Pick<Env, "DB">,
  c: UpgradeCandidate,
  now: number,
  by: number,
): Promise<void> {
  await env.DB.prepare(
    `UPDATE market_summaries SET attempts = attempts + ?3, next_try_at = ?4
     WHERE asset = ?1 AND round = ?2 AND source = 'template'`,
  )
    .bind(c.asset, c.round, by, now + RETRY_SECS)
    .run();
}
