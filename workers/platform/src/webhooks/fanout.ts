// Owned by workstream: sdk-webhooks. From an indexer event to queued deliveries. Called once per
// batch of events from the `EVENTS` queue consumer (src/indexer/publish.ts, `webhooksConsumer`).
//
// Cost when nobody subscribes (the common case): zero queue operations, zero Durable Object calls
// and no D1 write; the subscription list comes from a 30 s isolate cache. See ADR 0028.
import type { SafecrackEvent } from "@safecrack/shared";
import { WEBHOOK_LIMITS } from "@safecrack/shared/webhooks";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { takeLimit } from "../lib/rate-limit";
import { formatEvents, isWebhookType } from "./format";
import { activeSubscriptions, randomId } from "./store";

export const webhooksOn = (env: Pick<Env, "FEATURE_WEBHOOKS">) => env.FEATURE_WEBHOOKS === "on";

/** The Durable Object key of the shared daily budget of Queues operations. */
export const QUEUE_BUDGET_KEY = "budget:webhook-queue-ops";
const DAY = 24 * 3600;

const lastPoolSent = new Map<string, number>();
export const resetFanOutState = () => lastPoolSent.clear();

/** One PrizePoolUpdated per pool per 30 s: the last of a batch, and none while the window is open. */
function coalescePrizePool(events: SafecrackEvent[], nowMs: number): SafecrackEvent[] {
  const lastInBatch = new Map<string, SafecrackEvent>();
  for (const e of events) if (e.type === "PrizePoolUpdated") lastInBatch.set(e.data.pool, e);
  if (lastPoolSent.size > 1_000) lastPoolSent.clear();
  const keep = new Set<string>();
  for (const [pool, e] of lastInBatch) {
    const at = lastPoolSent.get(pool);
    if (at !== undefined && nowMs - at < WEBHOOK_LIMITS.prizePoolCoalesceSecs * 1000) continue;
    lastPoolSent.set(pool, nowMs);
    keep.add(e.id);
  }
  return events.filter((e) => e.type !== "PrizePoolUpdated" || keep.has(e.id));
}

export interface FanOutResult {
  queued: number;
  dead: number;
}

export async function fanOutEvents(
  env: Env,
  events: SafecrackEvent[],
  nowMs = Date.now(),
): Promise<FanOutResult> {
  const result: FanOutResult = { queued: 0, dead: 0 };
  if (!webhooksOn(env)) return result;
  let list = events.filter((e) => isWebhookType(e.type));
  if (!list.length) return result;
  const subs = await activeSubscriptions(env, nowMs);
  if (!subs.length) return result;
  const wanted = new Set(subs.flatMap((s) => [...s.events]));
  list = list.filter((e) => (wanted as Set<string>).has(e.type));
  list = coalescePrizePool(list, nowMs);
  if (!list.length) return result;

  const bodies = await formatEvents(env, list, wanted);
  if (!bodies.length) return result;

  const now = Math.floor(nowMs / 1000);
  const rows: { id: string; developer: string; endpoint: string }[] = [];
  const stmts: D1PreparedStatement[] = [];
  for (const body of bodies) {
    const text = JSON.stringify(body);
    for (const sub of subs) {
      if (!sub.events.has(body.type as never)) continue;
      const id = randomId("dl_");
      rows.push({ id, developer: sub.developer, endpoint: sub.id });
      // The unique (endpoint_id, event_id) makes a replayed event a no-op: changes = 0.
      stmts.push(
        env.DB.prepare(
          `INSERT INTO webhook_deliveries
             (id, endpoint_id, event_id, event_type, status, attempts, body, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?)
           ON CONFLICT (endpoint_id, event_id) DO NOTHING`,
        ).bind(id, sub.id, body.id, body.type, text, now, now),
      );
    }
  }
  if (!stmts.length) return result;
  const inserted = await env.DB.batch(stmts);
  const fresh = rows.filter((_, i) => (inserted[i]?.meta.changes ?? 0) > 0);
  if (!fresh.length) return result;

  // Budgets. Per developer first (500 a day), then the shared Queues allowance (3 ops each).
  const allowed: string[] = [];
  const over: string[] = [];
  const byDev = new Map<string, typeof fresh>();
  for (const r of fresh) byDev.set(r.developer, [...(byDev.get(r.developer) ?? []), r]);
  const underDevCap: typeof fresh = [];
  for (const [dev, mine] of byDev) {
    const { granted } = await takeLimit(
      env,
      `webhooks:dev:${dev}`,
      mine.length,
      WEBHOOK_LIMITS.deliveriesPerDeveloperPerDay,
      DAY,
    );
    underDevCap.push(...mine.slice(0, granted));
    over.push(...mine.slice(granted).map((r) => r.id));
  }
  if (underDevCap.length) {
    const { granted } = await takeLimit(
      env,
      QUEUE_BUDGET_KEY,
      underDevCap.length * WEBHOOK_LIMITS.opsPerDelivery,
      WEBHOOK_LIMITS.queueOpsPerDay,
      DAY,
    );
    const n = Math.floor(granted / WEBHOOK_LIMITS.opsPerDelivery);
    allowed.push(...underDevCap.slice(0, n).map((r) => r.id));
    over.push(...underDevCap.slice(n).map((r) => r.id));
  }
  if (over.length) {
    await markDead(env, over, "budget", now);
    result.dead += over.length;
  }
  for (let i = 0; i < allowed.length; i += 100) {
    const chunk = allowed.slice(i, i + 100);
    try {
      await env.WEBHOOKS.sendBatch(chunk.map((d) => ({ body: { d } })));
      result.queued += chunk.length;
    } catch (err) {
      log("error", "webhooks.queue_send_failed", { err: String(err), count: chunk.length });
      await markDead(env, chunk, "queue", now);
      result.dead += chunk.length;
    }
  }
  return result;
}

export async function markDead(
  env: Env,
  ids: string[],
  reason: string,
  now: number,
): Promise<void> {
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    await env.DB.prepare(
      `UPDATE webhook_deliveries SET status = 'dead', reason = ?, updated_at = ?
       WHERE id IN (${chunk.map(() => "?").join(",")}) AND status IN ('pending', 'retrying')`,
    )
      .bind(reason, now, ...chunk)
      .run();
  }
}

/** The `EVENTS` queue consumer (src/indexer/publish.ts): a no-op while the flag is off. */
export const webhooksConsumer = async (events: SafecrackEvent[], env: Env): Promise<void> => {
  await fanOutEvents(env, events);
};
