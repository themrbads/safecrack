// Owned by workstream: sdk-webhooks. From an indexer event to queued deliveries. Called once per
// batch of events from the `EVENTS` queue consumer (src/indexer/publish.ts, `webhooksConsumer`).
//
// Cost when nobody subscribes (the common case): zero queue operations, zero Durable Object calls
// and no D1 write; the subscription list comes from a 30 s isolate cache. See ADR 0028.
import type { SafecrackEvent } from "@safecrack/shared";
import { WEBHOOK_LIMITS, type WebhookEvent } from "@safecrack/shared/webhooks";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { takeLimit } from "../lib/rate-limit";
import { formatEvents, isWebhookType } from "./format";
import { activeSubscriptions, randomId, type Subscription } from "./store";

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

/** What one consumer invocation may spend (50 subrequests in all): see ADR 0028. */
export const FANOUT_LIMITS = {
  /** One daily-cap Durable Object call per developer. */
  developersPerInvocation: 10,
  /** Rows one invocation may insert and queue (3 `sendBatch` calls at most). */
  deliveriesPerInvocation: 300,
};

/** The rest of a fan-out that did not fit in one invocation: already formatted, privacy applied. */
export interface DeferredFanOut {
  bodies: WebhookEvent[];
  /** Developers still to serve. */
  devs: string[];
}
/** `{ d }` is one delivery to send; `{ fan }` hands the rest of a fan-out to a later invocation. */
export interface WebhookQueueMessage {
  d?: string;
  fan?: DeferredFanOut;
}

export interface FanOutResult {
  queued: number;
  /** Rows written as `dead` (the queue was down). */
  dead: number;
  /** Deliveries never written: a developer over 500 a day, or the shared queue allowance spent. */
  skipped: number;
  /** Developers handed to a later invocation. */
  deferred: number;
}

export async function fanOutEvents(
  env: Env,
  events: SafecrackEvent[],
  nowMs = Date.now(),
): Promise<FanOutResult> {
  const result: FanOutResult = { queued: 0, dead: 0, skipped: 0, deferred: 0 };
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
  return fanOutBodies(env, bodies, subs, nowMs);
}

/**
 * Cheap checks first, writes last: a developer's 500 a day and the shared Queues allowance are
 * taken BEFORE any row is inserted, so a developer over the cap (or a spent allowance) costs no D1
 * write. A delivery row is about 4 row writes, and D1 allows 100k a day. Developers beyond
 * `developersPerInvocation` (or `deliveriesPerInvocation` rows) go to one `{ fan }` queue message.
 */
export async function fanOutBodies(
  env: Env,
  bodies: WebhookEvent[],
  subs: Subscription[],
  nowMs: number,
  only?: ReadonlySet<string>,
): Promise<FanOutResult> {
  const result: FanOutResult = { queued: 0, dead: 0, skipped: 0, deferred: 0 };
  const now = Math.floor(nowMs / 1000);
  type Pair = { developer: string; endpoint: string; body: WebhookEvent };
  const byDev = new Map<string, Pair[]>();
  for (const body of bodies) {
    for (const sub of subs) {
      if (only && !only.has(sub.developer)) continue;
      if (!sub.events.has(body.type as never)) continue;
      const mine = byDev.get(sub.developer) ?? [];
      mine.push({ developer: sub.developer, endpoint: sub.id, body });
      byDev.set(sub.developer, mine);
    }
  }
  if (!byDev.size) return result;

  const served: [string, Pair[]][] = [];
  const later: string[] = [];
  let rows = 0;
  for (const [dev, mine] of byDev) {
    const fits =
      served.length < FANOUT_LIMITS.developersPerInvocation &&
      (served.length === 0 || rows + mine.length <= FANOUT_LIMITS.deliveriesPerInvocation);
    if (fits) {
      served.push([dev, mine]);
      rows += mine.length;
    } else later.push(dev);
  }

  // 1. Per developer: 500 first deliveries a day.
  const underDevCap: Pair[] = [];
  for (const [dev, mine] of served) {
    const { granted } = await takeLimit(
      env,
      `webhooks:dev:${dev}`,
      mine.length,
      WEBHOOK_LIMITS.deliveriesPerDeveloperPerDay,
      DAY,
    );
    underDevCap.push(...mine.slice(0, granted));
    result.skipped += mine.length - granted;
  }
  // 2. The shared Queues allowance, 3 operations a delivery.
  let allowed: Pair[] = [];
  if (underDevCap.length) {
    const { granted } = await takeLimit(
      env,
      QUEUE_BUDGET_KEY,
      underDevCap.length * WEBHOOK_LIMITS.opsPerDelivery,
      WEBHOOK_LIMITS.queueOpsPerDay,
      DAY,
    );
    const n = Math.floor(granted / WEBHOOK_LIMITS.opsPerDelivery);
    allowed = underDevCap.slice(0, n);
    result.skipped += underDevCap.length - n;
  }
  if (result.skipped) {
    log("warn", "webhooks.fanout_over_budget", { skipped: result.skipped });
  }

  // 3. Insert what is paid for, in one batch. The unique (endpoint_id, event_id) makes a replayed
  // event a no-op: changes = 0.
  const ids: string[] = [];
  if (allowed.length) {
    const stmts = allowed.map((p) => {
      const id = randomId("dl_");
      ids.push(id);
      return env.DB.prepare(
        `INSERT INTO webhook_deliveries
           (id, endpoint_id, event_id, event_type, status, attempts, body, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?)
         ON CONFLICT (endpoint_id, event_id) DO NOTHING`,
      ).bind(id, p.endpoint, p.body.id, p.body.type, JSON.stringify(p.body), now, now);
    });
    const inserted = await env.DB.batch(stmts);
    const fresh = ids.filter((_, i) => (inserted[i]?.meta.changes ?? 0) > 0);
    for (let i = 0; i < fresh.length; i += 100) {
      const chunk = fresh.slice(i, i + 100);
      try {
        await env.WEBHOOKS.sendBatch(chunk.map((d) => ({ body: { d } })));
        result.queued += chunk.length;
      } catch (err) {
        log("error", "webhooks.queue_send_failed", { err: String(err), count: chunk.length });
        await markDead(env, chunk, "queue", now);
        result.dead += chunk.length;
      }
    }
  }

  // 4. The developers that did not fit: one message, paid from the same allowance (3 operations).
  if (later.length) await defer(env, bodies, later, result);
  return result;
}

async function defer(
  env: Env,
  bodies: WebhookEvent[],
  devs: string[],
  result: FanOutResult,
): Promise<void> {
  const fan: DeferredFanOut = { bodies, devs };
  const { granted } = await takeLimit(
    env,
    QUEUE_BUDGET_KEY,
    WEBHOOK_LIMITS.opsPerDelivery,
    WEBHOOK_LIMITS.queueOpsPerDay,
    DAY,
  );
  try {
    if (granted < WEBHOOK_LIMITS.opsPerDelivery) throw new Error("queue allowance spent");
    if (JSON.stringify(fan).length > 100_000) throw new Error("too large to hand over");
    await env.WEBHOOKS.send({ fan });
    result.deferred += devs.length;
  } catch (err) {
    log("error", "webhooks.fanout_defer_failed", { err: String(err), developers: devs.length });
    result.skipped += devs.length;
  }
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
