// Owned by workstream: partners. The cron job (one line in src/jobs.ts) and nothing else; the
// routes live in src/routes/partners.ts.
//
// Budget per tick (shares the 50 subrequests with every job): minute % 10 === 0 rolls campaign
// counts up (2 D1 calls); minute % 10 === 5 sends reward events (2 calls); odd minutes look for
// an approved announcement to send to followers (1 call when there is none, about 10 at most
// when there is, NOTIFY_PER_TICK notifications).
import type { Job } from "../jobs";
import { log } from "../lib/log";
import { runAnnouncementFanout } from "./announcements";
import { runRollup } from "./analytics";
import { partnersOn } from "./flag";
import { runRewardPass } from "./rewards";

export const partnersJob: Job = {
  name: "partners",
  async run(env, _ctx, scheduledTime) {
    if (!partnersOn(env)) return;
    const now = Math.floor(scheduledTime / 1000);
    const minute = Math.floor(scheduledTime / 60_000);
    // Each pass is isolated: one failing pass never blocks the others.
    const pass = async (name: string, fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (err) {
        log("error", "partners.pass_failed", { pass: name, err: String(err) });
      }
    };
    if (minute % 10 === 0) await pass("rollup", () => runRollup(env, now));
    else if (minute % 10 === 5) await pass("rewards", () => runRewardPass(env, now));
    else if (minute % 2 === 1) await pass("announcements", () => runAnnouncementFanout(env, now));
  },
};
