// Owned by workstream: public-api. The cron job: flush this isolate's usage counters (most ticks
// there are none, so it costs no D1 call) and, once an hour, drop usage rows older than 90 days.
// Request isolates flush their own counters from waitUntil (src/public/auth.ts); this is the
// backstop for counters left behind in the cron isolate and for the prune.
import type { Job } from "../jobs";
import { publicApiOn } from "./flag";
import { meter, pruneUsage } from "./meter";

export const apiUsageJob: Job = {
  name: "public-api.usage",
  async run(env, _ctx, scheduledTime) {
    if (!publicApiOn(env)) return;
    const tick = Math.floor(scheduledTime / 60_000);
    if (tick % 5 === 0) await meter.flush(env, scheduledTime);
    if (tick % 60 === 0) await pruneUsage(env, scheduledTime);
  },
};
