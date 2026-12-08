// The minute cron, observed: wraps every job from src/jobs.ts so its result is recorded
// (job-runs.ts) and a real failure is reported (report.ts), skips work that load shedding has
// paused (quota.ts), and runs the health sampler first so it always has its share of the tick's
// budget. With both flags off this is exactly runJobs(): nothing is wrapped or added.
import { type Job, jobs, runJobs } from "../jobs";
import { CronBudget } from "../lib/cron-budget";
import type { Env } from "../lib/env";
import { flushJobRuns, type JobResult, observe } from "./job-runs";
import { isShed, type Shed } from "./quota";
import { healthSamplerJob } from "./sampler";

/** Job names that load shedding pauses. `trending` and `leaderboards` are the first to go. */
export const SHEDDABLE: Record<string, Shed> = {
  "discussions-trending": "trending",
  leaderboards: "leaderboards",
};

export async function runObservedJobs(
  env: Env,
  ctx: ExecutionContext,
  scheduledTime: number,
  list: readonly Job[] = jobs,
  budget = new CronBudget(),
): Promise<void> {
  if (env.FEATURE_STATUS !== "on" && env.FEATURE_ERROR_REPORTING !== "on") {
    return runJobs(env, ctx, scheduledTime, list, budget);
  }
  const results: JobResult[] = [];
  const skip = async (name: string) => {
    const work = SHEDDABLE[name];
    return work ? await isShed(env, work) : false;
  };
  const wrapped = list.map((job) => observe(job, results, env, skip));
  try {
    await runJobs(env, ctx, scheduledTime, [healthSamplerJob as Job, ...wrapped], budget);
  } finally {
    // The metered DB, so this batch is counted in the tick's D1 budget like every job's.
    if (env.FEATURE_STATUS === "on") {
      await flushJobRuns({ ...env, DB: budget.d1.bind(env.DB) }, results, scheduledTime);
    }
  }
}
