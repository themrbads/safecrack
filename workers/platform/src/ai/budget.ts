// Owned by workstream: ai-assistant. The neuron ledger (ADR 0023). Cloudflare gives the whole
// project 10,000 neurons a day for free; this file decides who may spend them, so one feature
// can't starve the rest. One D1 row per UTC day and bucket; a reservation is one conditional
// statement, so two parallel requests can never overspend (D1 serialises writes).
import {
  AI_BUCKET_CAPS,
  AI_DAILY_NEURONS,
  AI_RATES,
  AI_STOP_NEURONS,
  AI_UNKNOWN_RATE,
  type AiBucket,
} from "@safecrack/shared/ai";
import type { Env } from "../lib/env";
import { log } from "../lib/log";

/** UTC day, the same boundary Cloudflare resets its own allowance on. */
export const aiDay = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

/** Rough token count from characters (English and JSON: about 3.5 characters a token). */
export const estimateTokens = (chars: number) => Math.ceil(chars / 3.5);

export function neuronsFor(model: string, inputTokens: number, outputTokens: number): number {
  const r = AI_RATES[model] ?? AI_UNKNOWN_RATE;
  return Math.ceil((inputTokens * r.inPerM + outputTokens * r.outPerM) / 1_000_000);
}

/** Worst-case cost of one call: the whole prompt in, the whole output allowance out. */
export const estimateNeurons = (model: string, inputChars: number, maxOutputTokens: number) =>
  Math.max(1, neuronsFor(model, estimateTokens(inputChars), maxOutputTokens));

/**
 * Reserve `estimate` neurons from `bucket` for today. True when it fit under the bucket's cap AND
 * the day's total stays under 90% of the allowance (so the reserve is never touched). The
 * statement either inserts the first row of the day or adds to it, and only when it fits.
 * Never throws: a D1 error reads as "no budget", which sends callers to their non-AI answer.
 */
export async function spendNeurons(
  env: Pick<Env, "DB">,
  bucket: AiBucket,
  estimate: number,
  now = Date.now(),
): Promise<boolean> {
  const cap = AI_BUCKET_CAPS[bucket];
  const n = Math.ceil(estimate);
  if (!(n > 0) || n > cap) return false;
  const day = aiDay(now);
  const total = `(SELECT COALESCE(SUM(used), 0) FROM ai_budget WHERE day = ?1)`;
  try {
    const r = await env.DB.prepare(
      `INSERT INTO ai_budget (day, bucket, used, calls) SELECT ?1, ?2, ?3, 1
        WHERE ?3 <= ?4 AND ${total} + ?3 <= ?5
       ON CONFLICT (day, bucket) DO UPDATE SET used = used + ?3, calls = calls + 1
        WHERE used + ?3 <= ?4 AND ${total} + ?3 <= ?5`,
    )
      .bind(day, bucket, n, cap, AI_STOP_NEURONS)
      .run();
    return (r.meta.changes ?? 0) > 0;
  } catch (e) {
    log("error", "ai budget reserve failed", { bucket, error: String(e) });
    return false;
  }
}

/** After the call: swap the reservation for what Cloudflare really charged (never below 0). */
export async function settleNeurons(
  env: Pick<Env, "DB">,
  bucket: AiBucket,
  reserved: number,
  actual: number,
  now = Date.now(),
): Promise<void> {
  const delta = Math.ceil(actual) - Math.ceil(reserved);
  if (delta === 0) return;
  try {
    await env.DB.prepare(
      `UPDATE ai_budget SET used = MAX(0, used + ?3) WHERE day = ?1 AND bucket = ?2`,
    )
      .bind(aiDay(now), bucket, delta)
      .run();
  } catch (e) {
    log("warn", "ai budget settle failed", { bucket, error: String(e) });
  }
}

export interface BudgetStatus {
  day: string;
  total: number;
  limit: number;
  buckets: Record<string, { used: number; cap: number; calls: number }>;
  /** True once the day's spending has reached the stop line (90%). */
  resting: boolean;
}

/** Today's ledger, one read. For the admin view, the "resting" panel and the measured-cost log. */
export async function budgetStatus(env: Pick<Env, "DB">, now = Date.now()): Promise<BudgetStatus> {
  const day = aiDay(now);
  const buckets: BudgetStatus["buckets"] = {};
  for (const [b, cap] of Object.entries(AI_BUCKET_CAPS)) buckets[b] = { used: 0, cap, calls: 0 };
  let total = 0;
  try {
    const { results } = await env.DB.prepare(
      `SELECT bucket, used, calls FROM ai_budget WHERE day = ?1`,
    )
      .bind(day)
      .all<{ bucket: string; used: number; calls: number }>();
    for (const r of results) {
      total += r.used;
      const b = buckets[r.bucket];
      if (b) {
        b.used = r.used;
        b.calls = r.calls;
      }
    }
  } catch {
    total = AI_DAILY_NEURONS; // can't read the ledger: behave as if it is empty
  }
  return { day, total, limit: AI_DAILY_NEURONS, buckets, resting: total >= AI_STOP_NEURONS };
}

/**
 * Count one question for `wallet` today. Returns the new count, or null when `perDay` is already
 * used. Only the count is stored, never the question or the answer.
 */
export async function spendUserQuestion(
  env: Pick<Env, "DB">,
  wallet: string,
  perDay: number,
  now = Date.now(),
): Promise<number | null> {
  try {
    const r = await env.DB.prepare(
      `INSERT INTO ai_usage_user (wallet, day, count) SELECT ?1, ?2, 1 WHERE ?3 >= 1
       ON CONFLICT (wallet, day) DO UPDATE SET count = count + 1 WHERE count < ?3`,
    )
      .bind(wallet, aiDay(now), perDay)
      .run();
    if ((r.meta.changes ?? 0) === 0) return null;
    const row = await env.DB.prepare(
      `SELECT count FROM ai_usage_user WHERE wallet = ?1 AND day = ?2`,
    )
      .bind(wallet, aiDay(now))
      .first<{ count: number }>();
    return row?.count ?? 1;
  } catch (e) {
    log("error", "ai user cap failed", { error: String(e) });
    return null;
  }
}

/** Questions used today, without counting one. */
export async function userQuestionsToday(
  env: Pick<Env, "DB">,
  wallet: string,
  now = Date.now(),
): Promise<number> {
  const row = await env.DB.prepare(`SELECT count FROM ai_usage_user WHERE wallet = ?1 AND day = ?2`)
    .bind(wallet, aiDay(now))
    .first<{ count: number }>()
    .catch(() => null);
  return row?.count ?? 0;
}

/** Give one question back (the answer failed before the model produced anything useful). */
export async function refundUserQuestion(
  env: Pick<Env, "DB">,
  wallet: string,
  now = Date.now(),
): Promise<void> {
  await env.DB.prepare(
    `UPDATE ai_usage_user SET count = MAX(0, count - 1) WHERE wallet = ?1 AND day = ?2`,
  )
    .bind(wallet, aiDay(now))
    .run()
    .catch(() => undefined);
}
