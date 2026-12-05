// The minute cron runs the indexer first. Jobs share its external and D1 request budgets and
// stagger heavier database and CPU work across the hour. Each job resumes from its own cursor.
import { vaultRoomsJob } from "./chat/vault";
import { communitiesJob } from "./communities";
import { mediaCleanupJob, trendingJob } from "./discussions";
import { leaderboardsJob } from "./leaderboards/job";
// (insights.crowd caps itself at RUN_CALLS = 14 calls for its work, about 25 in all.)
// (notifications spends at most NOTIFY_CALLS = 15 per tick, counted in notifications/budget.ts.)
import { crowdRollupJob } from "./insights/job";
import { CronBudget, isSubrequestLimit } from "./lib/cron-budget";
import type { Env } from "./lib/env";
import { log } from "./lib/log";
import { notificationsJob } from "./notifications/jobs";
import { retentionJob } from "./safety/retention";
import { progressionTick } from "./progression/evaluate";

export interface Job {
  /** Short stable name, used in logs. */
  name: string;
  /** UTC minute within the hour. Omit for a job that runs on every tick. */
  due?(minute: number): boolean;
  /** Use the trigger timestamp for the scheduled tick. */
  run(env: Env, ctx: ExecutionContext, scheduledTime: number, budget?: CronBudget): Promise<void>;
}

export const jobs: Job[] = [
  mediaCleanupJob,
  trendingJob,
  // Progression follows settlement. Keep it away from reconciliation (:05, :15, …) and
  // the insights sweep (:07, :17, …). Preserve the leaderboard's hourly prune at :00.
  {
    name: "progression",
    due: (minute) => minute % 5 === 1,
    run: async (env, _ctx, t) => {
      await progressionTick(env, t);
    },
  },
  crowdRollupJob,
  leaderboardsJob,
  notificationsJob,
  vaultRoomsJob,
  retentionJob,
  communitiesJob,
];

export async function runJobs(
  env: Env,
  ctx: ExecutionContext,
  scheduledTime: number,
  list: readonly Job[] = jobs,
  budget = new CronBudget(),
): Promise<void> {
  const minute = new Date(scheduledTime).getUTCMinutes();
  const jobsEnv = { ...env, DB: budget.d1.bind(env.DB) };
  for (const job of list) {
    if (job.due && !job.due(minute)) continue;
    if (budget.d1.remaining === 0) {
      log("warn", "jobs.deferred", { from: job.name });
      return;
    }
    try {
      await job.run(jobsEnv, ctx, scheduledTime, budget);
    } catch (err) {
      if (isSubrequestLimit(err)) {
        log("warn", "job.deferred", { job: job.name });
      } else {
        log("error", "job.failed", { job: job.name, err: String(err) });
      }
    }
  }
}
