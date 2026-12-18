// The minute cron runs the indexer first. Jobs share its external and D1 request budgets and
// stagger heavier database and CPU work across the hour. Each job resumes from its own cursor.
import { challengesJob } from "./challenges/job";
import { aiCommunityJob } from "./aicommunity";
import { aiMarketJob } from "./aimarket";
import { analyticsJob } from "./analytics/job";
import { botsJob } from "./bots/job";
import { vaultRoomsJob } from "./chat/vault";
import { communitiesJob } from "./communities";
import { communityChallengesJob } from "./community-challenges";
import { mediaCleanupJob, trendingJob } from "./discussions";
import { leaderboardsJob } from "./leaderboards/job";
// (insights.crowd caps itself at RUN_CALLS = 14 calls for its work, about 25 in all.)
// (referrals runs every 10th minute and spends at most about 15: see CRON_QUALIFY_ROWS and MAX_FLAG_CHECKS.)
// (public API usage runs on minute % 5 === 0: at most 2 D1 calls, a flush batch and, at minute 0,
// a prune delete, checked with budget.d1.require(2) before either (public/job.ts).)
// (notifications spends at most NOTIFY_CALLS = 15 per tick, counted in notifications/budget.ts.)
import { crowdRollupJob } from "./insights/job";
import { CronBudget, isSubrequestLimit } from "./lib/cron-budget";
import type { Env } from "./lib/env";
import { log } from "./lib/log";
import { blinkSweepJob } from "./share/actions";
import { referralsJob } from "./share/referrals";
import { socialNightly } from "./social/discovery";
import { notificationsJob } from "./notifications/jobs";
import { partnersJob } from "./partners";
import { apiUsageJob } from "./public/job";
import { oracleJob } from "./oracle/job";
import { retentionJob } from "./safety/retention";
import { webhooksJob } from "./webhooks/job";
import { progressionTick } from "./progression/evaluate";
import { tournamentsJob } from "./tournaments/job";
import { statsRollupJob } from "./profiles/job";
import { teamsJob } from "./teams";

export interface Job {
  /** Short stable name, used in logs. */
  name: string;
  /** UTC minute within the hour. Omit for a job that runs on every tick. */
  due?(minute: number): boolean;
  /**
   * Whether a run that was deferred at this UTC minute is worth running on a later tick. Only
   * for minute-keyed work that nothing else would redo before the next hour or sweep.
   */
  catchUp?(minute: number): boolean;
  /** Use the trigger timestamp for the scheduled tick. A caught-up run gets the missed time. */
  run(env: Env, ctx: ExecutionContext, scheduledTime: number, budget?: CronBudget): Promise<void>;
}

export const jobs: Job[] = [
  referralsJob, // sharing-growth: qualify referrals, resend rewards (every 10 min)
  blinkSweepJob, // sharing-growth: give back the Blink budget for tickets never signed (every 10 min)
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
  challengesJob,
  tournamentsJob,
  apiUsageJob,
  // Minute % 5 === 2 only; 2 subrequests (1 RPC read, 1 D1 batch), see oracle/job.ts.
  oracleJob,
  // Minute % 5 === 3 only; at most 6 subrequests (see bots/job.ts). Needs FEATURE_BOTS and a Telegram token.
  botsJob,
  socialNightly,
  // Runs on minute % 5 === 4 only; reserves 10 D1 calls (see profiles/job.ts).
  statsRollupJob,
  // Minutes 3, 13, 23, ...: team round scoring, matches and rollup (about 12 D1 calls).
  teamsJob,
  // minute % 10 === 0 rollup, 5 rewards, odd minutes announcements (see partners/index.ts).
  partnersJob,
  // ai-market: at most 1 external fetch (CoinGecko, daily) and 4 D1 calls a tick (aimarket/job.ts).
  aiMarketJob,
  // ai-community: at most 5 subrequests and 8 D1 calls a tick, one thing per tick (aicommunity/job.ts).
  aiCommunityJob,
  // Analytics rollup (ADR 0037): minute 23 hourly, plus catch-up ticks at minute % 10 === 3 only
  // while work is left. No outside requests; at most 6 D1 calls a tick (analytics/rollup.ts MAX_CALLS).
  analyticsJob,
  // Webhooks: 0 D1 calls most ticks; 1 on tick % 5 === 0 and 1 batch on tick % 60 === 1 (webhooks/job.ts).
  webhooksJob,
  // Last: its notifications are the one part of a tick whose size varies, so they only use what
  // the others left of the 50 subrequests.
  communitiesJob,
  communityChallengesJob,
];

// Deferred minute-keyed jobs wait in KV, as {job name: the scheduled time that was missed}. One
// read per tick; it only writes when a deferral appears or clears.
const DEFERRED_KEY = "cron:deferred";
const DEFERRED_MAX_AGE_MS = 50 * 60_000;

async function readDeferred(env: Env, now: number): Promise<Record<string, number>> {
  try {
    const raw = await env.CACHE.get<Record<string, unknown>>(DEFERRED_KEY, "json");
    const out: Record<string, number> = {};
    for (const [name, at] of Object.entries(raw ?? {})) {
      if (typeof at === "number" && now - at < DEFERRED_MAX_AGE_MS) out[name] = at;
    }
    return out;
  } catch (err) {
    log("warn", "jobs.deferred_read_failed", { err: String(err) });
    return {};
  }
}

async function writeDeferred(
  env: Env,
  before: Record<string, number>,
  after: Record<string, number>,
): Promise<void> {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  try {
    if (Object.keys(after).length) {
      await env.CACHE.put(DEFERRED_KEY, JSON.stringify(after), { expirationTtl: 3600 });
    } else {
      await env.CACHE.delete(DEFERRED_KEY);
    }
  } catch (err) {
    log("warn", "jobs.deferred_write_failed", { err: String(err) });
  }
}

export async function runJobs(
  env: Env,
  ctx: ExecutionContext,
  scheduledTime: number,
  list: readonly Job[] = jobs,
  budget = new CronBudget(),
): Promise<void> {
  const minute = new Date(scheduledTime).getUTCMinutes();
  const jobsEnv = { ...env, DB: budget.d1.bind(env.DB) };
  const tracked = list.some((job) => job.catchUp);
  const waiting = tracked ? await readDeferred(env, scheduledTime) : {};
  const deferred: Record<string, number> = {};
  let exhausted = false;
  for (const job of list) {
    const dueNow = !job.due || job.due(minute);
    const missed = waiting[job.name];
    if (!dueNow && missed === undefined) continue;
    // A recorded miss runs first, with the minute it missed, because a job checks its own
    // minute (a job with no `due` is due on every tick, so that check is all it has). The
    // current tick's own work follows when it is due.
    const times = [...(missed !== undefined ? [missed] : []), ...(dueNow ? [scheduledTime] : [])];
    for (const at of times) {
      // Keep the oldest miss: it is the one that is still waiting.
      const defer = () => {
        if (job.catchUp?.(new Date(at).getUTCMinutes())) deferred[job.name] ??= at;
      };
      if (exhausted || budget.d1.remaining === 0) {
        if (!exhausted) log("warn", "jobs.deferred", { from: job.name });
        exhausted = true;
        defer();
        continue;
      }
      try {
        await job.run(jobsEnv, ctx, at, budget);
      } catch (err) {
        if (isSubrequestLimit(err)) {
          log("warn", "job.deferred", { job: job.name });
          defer();
        } else {
          log("error", "job.failed", { job: job.name, err: String(err) });
        }
      }
    }
  }
  if (tracked) await writeDeferred(env, waiting, deferred);
}
