// Cron job registry. Every Wave 2+ workstream that needs periodic work adds ONE line to `jobs`
// (keep it sorted by name). The Worker's minute cron runs the indexer step first, then each job
// in order, each in its own try/catch so one failing job never stops the others.
//
// Budget per invocation (Workers Free): 10 ms CPU and 50 subrequests (a D1 batch is one) for the
// indexer and every job together. Keep each job to a few D1 calls per tick; do heavy work in
// pages and keep a cursor so the next tick carries on.
import { vaultRoomsJob } from "./chat/vault";
import { communitiesJob } from "./communities";
import { mediaCleanupJob, trendingJob } from "./discussions";
import { leaderboardsJob } from "./leaderboards/job";
// (insights.crowd caps itself at RUN_CALLS = 14 calls for its work, about 25 in all.)
// (public API usage: 0 D1 calls most ticks, 1 delete on tick % 60 (public/job.ts).)
// (notifications spends at most NOTIFY_CALLS = 15 per tick, counted in notifications/budget.ts.)
import { crowdRollupJob } from "./insights/job";
import type { Env } from "./lib/env";
import { log } from "./lib/log";
import { notificationsJob } from "./notifications/jobs";
import { apiUsageJob } from "./public/job";
import { retentionJob } from "./safety/retention";
import { webhooksJob } from "./webhooks/job";
import { progressionTick } from "./progression/evaluate";
import { statsRollupJob } from "./profiles/job";

export interface Job {
  /** Short stable name, used in logs. */
  name: string;
  /** `scheduledTime` is the cron's ms timestamp (use it, not Date.now(), for "which tick is this"). */
  run(env: Env, ctx: ExecutionContext, scheduledTime: number): Promise<void>;
}

export const jobs: Job[] = [
  mediaCleanupJob,
  trendingJob,
  leaderboardsJob,
  crowdRollupJob,
  notificationsJob,
  { name: "progression", run: (env, _ctx, t) => progressionTick(env, t).then(() => {}) },
  vaultRoomsJob,
  retentionJob,
  // Runs on minute % 5 === 4 only; at most about 18 subrequests (see profiles/job.ts).
  statsRollupJob,
  apiUsageJob,
  // Webhooks: 0 D1 calls most ticks; 1 on tick % 5 === 0 and 1 batch on tick % 60 === 1 (webhooks/job.ts).
  webhooksJob,
  // Last: its notifications are the one part of a tick whose size varies, so they only use what
  // the others left of the 50 subrequests.
  communitiesJob,
];

export async function runJobs(
  env: Env,
  ctx: ExecutionContext,
  scheduledTime: number,
  list: readonly Job[] = jobs,
): Promise<void> {
  for (const job of list) {
    try {
      await job.run(env, ctx, scheduledTime);
    } catch (err) {
      log("error", "job.failed", { job: job.name, err: String(err) });
    }
  }
}
