// Counters the assistant reports so the AI health panel can show rates. Each call is one D1
// write (about 2,000 a day at the assistant's own caps). Never throws, and does nothing while
// FEATURE_ANALYTICS is off. The assistant calls this inside ctx.waitUntil.
import { type AiCounter, dayKey } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { analyticsOn } from "./flag";

export async function countAi(env: Env, name: AiCounter, n = 1, at = Date.now()): Promise<void> {
  if (!analyticsOn(env)) return;
  try {
    await env.DB.prepare(
      `INSERT INTO analytics_daily (day, metric, dim, value) VALUES (?1, ?2, '', ?3)
       ON CONFLICT (day, metric, dim) DO UPDATE SET value = value + excluded.value`,
    )
      .bind(dayKey(Math.floor(at / 1000)), name, Math.max(1, Math.floor(n)))
      .run();
  } catch (err) {
    log("warn", "analytics.count_ai_failed", { name, err: String(err) });
  }
}
