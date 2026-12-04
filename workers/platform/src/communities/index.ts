// Owned by workstream: communities. Registers the "community" content adapter with moderation
// (report a community, archive it, restore it) and the cron jobs.
import type { Job } from "../jobs";
import { registerContentAdapter } from "./deps";
import { runAnnouncementFanout, runEventReminders } from "./events";
import { runBoardFeeder, runStatsRollup } from "./stats";
import { communityById, parseJsonArray, setArchived } from "./store";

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
      removed: c.archived_at !== null,
    };
  },
  async remove(env, id) {
    await setArchived(env, id, true);
  },
  async restore(env, id) {
    await setArchived(env, id, false);
  },
});

const minute = (ms: number) => Math.floor(ms / 60_000);

/**
 * Cron work, every minute: reminders and announcement pages (one cheap indexed read each when
 * there is nothing to do), the stats pass (starts every 15 minutes), and the leaderboard feeder
 * every 5 minutes.
 */
export const communitiesJob: Job = {
  name: "communities",
  async run(env, _ctx, scheduledTime) {
    const now = Math.floor(scheduledTime / 1000);
    await runEventReminders(env, now);
    await runAnnouncementFanout(env, now);
    await runStatsRollup(env, now);
    if (minute(scheduledTime) % 5 === 0) await runBoardFeeder(env, now);
  },
};
