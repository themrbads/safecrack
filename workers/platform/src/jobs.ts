// Cron job registry. Every Wave 2+ workstream that needs periodic work adds ONE line to `jobs`
// (keep it sorted by name). The Worker's minute cron runs the indexer step first, then each job
// in order, each in its own try/catch so one failing job never stops the others.
//
// Budget per invocation (Workers Free): 10 ms CPU and 50 subrequests (a D1 batch is one) for the
// indexer and every job together. Keep each job to a few D1 calls per tick; do heavy work in
// pages and keep a cursor so the next tick carries on.
import { aiCommunityJob } from "./aicommunity";
import { aiMarketJob } from "./aimarket";
import { vaultRoomsJob } from "./chat/vault";
import { communitiesJob } from "./communities";
import { mediaCleanupJob, trendingJob } from "./discussions";
import { leaderboardsJob } from "./leaderboards/job";
// (insights.crowd caps itself at RUN_CALLS = 14 calls for its work, about 25 in all.)
// (notifications spends at most NOTIFY_CALLS = 15 per tick, counted in notifications/budget.ts.)
import { crowdRollupJob } from "./insights/job";
import type { Env } from "./lib/env";
import { log } from "./lib/log";
import { notificationsJob } from "./notifications/jobs";
import { retentionJob } from "./safety/retention";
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
  // ai-market: 1 external fetch and at most 4 D1 calls a tick, one thing per tick (aimarket/job.ts).
  aiMarketJob,
  // ai-community: at most 5 subrequests and 8 D1 calls a tick, one thing per tick (aicommunity/job.ts).
  aiCommunityJob,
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
