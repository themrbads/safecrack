// Owned by workstream: sdk-webhooks. The cron job. At most one D1 call per tick:
//   tick % 5 === 0   switch off endpoints that keep failing (20 dead deliveries in a row, or 3 days)
//   tick % 60 === 0  keep the last 100 deliveries per endpoint, close ones that got lost
// Most ticks do nothing and cost nothing. Off (flag) does nothing at all.
import { WEBHOOK_LIMITS } from "@safecrack/shared/webhooks";
import type { Job } from "../jobs";
import { webhooksOn } from "./fanout";
import { clearEndpointCache } from "./store";

export const webhooksJob: Job = {
  name: "webhooks",
  // The only minutes that do anything. D1 calls count against the tick's shared budget (jobs.ts
  // hands every job a metered `env.DB`, lib/cron-budget.ts), and a skipped tick costs nothing.
  due: (minute) => minute % 5 === 0 || minute === 1,
  async run(env, _ctx, scheduledTime) {
    if (!webhooksOn(env)) return;
    const tick = Math.floor(scheduledTime / 60_000);
    const now = Math.floor(scheduledTime / 1000);
    if (tick % 5 === 0) {
      const res = await env.DB.prepare(
        `UPDATE webhook_endpoints SET active = 0, disabled_at = ?, disabled_reason = 'failing'
         WHERE active = 1 AND (consecutive_failures >= ? OR (first_failure_at IS NOT NULL AND first_failure_at <= ?))`,
      )
        .bind(
          now,
          WEBHOOK_LIMITS.disableAfterConsecutiveFailures,
          now - WEBHOOK_LIMITS.disableAfterFailingSecs,
        )
        .run();
      if ((res.meta.changes ?? 0) > 0) clearEndpointCache();
    } else if (tick % 60 === 1) {
      await env.DB.batch([
        env.DB.prepare(
          `DELETE FROM webhook_deliveries WHERE id IN (
             SELECT id FROM (
               SELECT id, ROW_NUMBER() OVER (PARTITION BY endpoint_id ORDER BY created_at DESC, id DESC) AS rn
               FROM webhook_deliveries
             ) WHERE rn > ? LIMIT 500)`,
        ).bind(WEBHOOK_LIMITS.keepDeliveriesPerEndpoint),
        // A delivery nobody settled in a day lost its queue message (retries wait at most 6 hours).
        env.DB.prepare(
          `UPDATE webhook_deliveries SET status = 'dead', reason = 'stale', updated_at = ?
           WHERE status IN ('pending', 'retrying') AND updated_at < ?`,
        ).bind(now, now - 86_400),
      ]);
    }
  },
};
