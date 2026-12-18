// Owned by workstream: spectator-events. The challenge tracker's cron job (flag-gated).
import type { Job } from "../jobs";
import { runChallengesTick } from "./job";

/** Every 5th minute, offset by one so it never shares a tick with the other 5-minute jobs. */
export const communityChallengesJob: Job = {
  name: "community-challenges",
  due: (minute) => minute % 5 === 1,
  // The scheduler binds env.DB to the shared cron budget (lib/cron-budget.ts), so every D1 call
  // here is counted against the 50 per invocation, and the tick stops cleanly when it runs out.
  async run(env, _ctx, scheduledTime) {
    if (env.FEATURE_COMMUNITY_CHALLENGES !== "on") return;
    await runChallengesTick(env, Math.floor(scheduledTime / 1000));
  },
};
