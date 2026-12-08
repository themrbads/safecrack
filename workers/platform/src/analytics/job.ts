// Owned by workstream: analytics-data. The `analytics` cron job (registered in src/jobs.ts).
//
// Budget (ADR 0037, decision 2): no outside requests, and at most MAX_CALLS = 6 D1 calls a tick
// (a batch is one). A tick is one of three kinds:
//   minute 23 of every hour   the hourly rhythm: ingest a page, then recompute the last 3 days;
//   minute % 10 === 3 after   a catch-up tick, only while the state table says work is left (a
//                             full ingest page, history to freeze, or the once-a-day slow pass);
//   anything else             returns at once, without touching D1.
// The catch-up check costs one D1 call; the step itself costs 3 to 5 more.
import type { Job } from "../jobs";
import { log } from "../lib/log";
import { analyticsOn } from "./flag";
import { analyticsStep, hasPendingWork, MAX_CALLS } from "./rollup";

export const HOURLY_MINUTE = 23;
export const isAnalyticsTick = (minute: number) => minute === HOURLY_MINUTE || minute % 10 === 3;

export const analyticsJob: Job = {
  name: "analytics",
  async run(env, _ctx, scheduledTime, budget) {
    if (!analyticsOn(env)) return;
    const minute = new Date(scheduledTime).getUTCMinutes();
    if (!isAnalyticsTick(minute)) return;
    // The shared 50-call D1 budget (lib/cron-budget.ts): skip, and let runJobs defer us, when a
    // whole step does not fit in what the other jobs left.
    budget?.d1.require(MAX_CALLS + 1);
    const now = Math.floor(scheduledTime / 1000);
    // The hourly tick always works; a catch-up tick works only when something is waiting.
    if (minute !== HOURLY_MINUTE && !(await hasPendingWork(env.DB, now))) return;
    const r = await analyticsStep(env.DB, { now });
    if (r.written || r.deleted || r.scanned || r.pending) log("info", "analytics.step", { ...r });
  },
};
