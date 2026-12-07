// Owned by workstream: insights. The crowd rollup as a cron job (src/jobs.ts).
import type { Job } from "../jobs";
import { log } from "../lib/log";
import { insightsOn } from "./flag";
import { RUN_CALLS, runCrowdRollup } from "./rollup";

/** RUN_CALLS for the work plus the sweep and the job state around it (about 25 in all). */
const CROWD_JOB_CALLS = RUN_CALLS + 11;

/**
 * Sweep on minutes 7, 27, 37, 47 and 57, after reconcile (:05, :15, ...) has had its say. :17
 * is the retention job's minute, so the job is not due then and that sweep is left out.
 */
export const isSweepTick = (at: number) => new Date(at).getUTCMinutes() % 10 === 7;

export const crowdRollupJob: Job = {
  name: "insights.crowd",
  due: (minute) => minute !== 17 && minute % 5 === 2,
  // The plain rollup comes round every 5 minutes; only a missed sweep is worth running later.
  catchUp: (minute) => minute % 10 === 7,
  async run(env, _ctx, at, budget) {
    if (!insightsOn(env)) return;
    budget?.d1.require(CROWD_JOB_CALLS);
    const r = await runCrowdRollup(env.DB, Math.floor(at / 1000), { sweep: isSweepTick(at) });
    if (r.rounds) log("info", "insights.rollup", { ...r });
  },
};
