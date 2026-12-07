// Owned by workstream: spectator-events. The challenge tracker's cron job (flag-gated).
import type { Job } from "../jobs";
import { runChallengesTick } from "./job";

/** Every 5th minute, offset by one so it never shares a tick with the other 5-minute jobs. */
export const communityChallengesJob: Job = {
  name: "community-challenges",
  async run(env, _ctx, scheduledTime) {
    if (env.FEATURE_COMMUNITY_CHALLENGES !== "on") return;
    if (Math.floor(scheduledTime / 60_000) % 5 !== 1) return;
    await runChallengesTick(env, Math.floor(scheduledTime / 1000));
  },
};
