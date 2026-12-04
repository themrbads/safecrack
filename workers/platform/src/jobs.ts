// The minute cron runs the indexer first. Jobs share its external request budget and
// stagger heavier database/CPU work across the hour. Each job resumes from its own cursor.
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
  /** `scheduledTime` is the cron's ms timestamp (use it, not Date.now(), for "which tick is this"). */
  /** UTC minute within the hour. Omit for a job that runs on every tick. */
  due?(minute: number): boolean;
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
  { ...crowdRollupJob, due: (minute) => minute % 5 === 2 },
  { ...leaderboardsJob, due: (minute) => minute === 0 || minute % 5 === 3 },
  notificationsJob,
  retentionJob,
  // Last: its notifications are the one part of a tick whose size varies, so they only use what
  // the others left of the 50 subrequests.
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
  for (const job of list) {
    if (job.due && !job.due(minute)) continue;
    try {
      await job.run(env, ctx, scheduledTime, budget);
    } catch (err) {
      if (isSubrequestLimit(err)) {
        log("warn", "job.deferred", { job: job.name });
      } else {
        log("error", "job.failed", { job: job.name, err: String(err) });
      }
    }
  }
}
