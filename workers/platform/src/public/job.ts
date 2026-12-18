// Owned by workstream: public-api. The cron job: flush this isolate's usage counters (most ticks
// there are none, so it costs no D1 call) and, once an hour, drop usage rows older than 90 days.
// Request isolates flush their own counters from waitUntil (src/public/auth.ts); this is the
// backstop for counters left behind in the cron isolate and for the prune.
// D1 budget: at most 2 calls on a tick (1 batch for the flush when there are counters, 1 delete
// for the prune at minute 0), checked against the tick's budget before either is spent.
import type { Job } from "../jobs";
import { publicApiOn } from "./flag";
import { meter, pruneUsage } from "./meter";

export const apiUsageJob: Job = {
  name: "public-api.usage",
  // Flush every 5 minutes; the prune rides on the minute-0 tick.
  due: (minute) => minute % 5 === 0,
  async run(env, _ctx, scheduledTime, budget) {
    if (!publicApiOn(env)) return;
    const prune = new Date(scheduledTime).getUTCMinutes() === 0;
    const flush = meter.pending() > 0;
    // Check the whole unit first: a flush that ran and then lost its prune to the budget would
    // put counts back and spend the daily write budget again on the retry.
    budget?.d1.require((flush ? 1 : 0) + (prune ? 1 : 0));
    if (flush) await meter.flush(env, scheduledTime);
    if (prune) await pruneUsage(env, scheduledTime);
  },
};
