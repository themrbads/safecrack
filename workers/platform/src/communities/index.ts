// Owned by workstream: communities. Registers the "community" content adapter with moderation
// (report a community, archive it, restore it) and the cron jobs.
import type { Job } from "../jobs";
import { registerContentAdapter } from "./deps";
import { NOTIFY_PER_TICK, notifyBudget, runAnnouncementFanout, runEventReminders } from "./events";
import { runBoardFeeder, runStatsRollup } from "./stats";
import { communityById, parseJsonArray, setRemoved } from "./store";

registerContentAdapter("community", {
  async describe(env, id) {
    const c = await communityById(env, id);
    if (!c) return null;
    return {
      author: c.owner,
      scope: { kind: "community", id: c.id },
      text: [c.name, c.description, ...parseJsonArray(c.rules)].join("\n"),
      createdAt: c.created_at,
      url: `/c/${c.slug}`,
      removed: c.removed_at !== null,
    };
  },
  async remove(env, id) {
    await setRemoved(env, id, true);
  },
  async restore(env, id) {
    await setRemoved(env, id, false);
  },
});

const minute = (ms: number) => Math.floor(ms / 60_000);

/**
 * Cron work, every minute, only with FEATURE_COMMUNITIES=on: reminders and announcement pages
 * (at most NOTIFY_PER_TICK notifications between them: a free-plan invocation gets 50
 * subrequests for every job, and this job runs last), the stats pass (starts every 15 minutes), and the leaderboard feeder every 5
 * minutes. The stats and feeder passes sit out a tick that sent notifications.
 */
export const communitiesJob: Job = {
  name: "communities",
  async run(env, _ctx, scheduledTime) {
    if (env.FEATURE_COMMUNITIES !== "on") return;
    const now = Math.floor(scheduledTime / 1000);
    // One budget read per tick, shared by both fan-outs.
    const room = Math.min(NOTIFY_PER_TICK, await notifyBudget(env, now));
    const attempts = { left: room };
    if (attempts.left > 0) await runEventReminders(env, now, attempts);
    if (attempts.left > 0) await runAnnouncementFanout(env, now, attempts);
    if (attempts.left < room) return;
    await runStatsRollup(env, now);
    if (minute(scheduledTime) % 5 === 0) await runBoardFeeder(env, now);
  },
};
