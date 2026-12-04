// Owned by workstream: profiles-stats. The `stats-rollup` cron job (registered in src/jobs.ts).
import type { Job } from "../jobs";
import { log } from "../lib/log";
import { rollupStep } from "./rollup";

/** Minutes past the hour (mod 10) when the catch-up pass runs: not on the indexer's reconcile tick. */
const CATCH_UP_MINUTE = 7;

export const statsRollupJob: Job = {
  name: "stats-rollup",
  async run(env, _ctx, scheduledTime) {
    const catchUp = new Date(scheduledTime).getUTCMinutes() % 10 === CATCH_UP_MINUTE;
    const r = await rollupStep(env.DB, { now: Math.floor(scheduledTime / 1000), catchUp });
    if (r.facts || r.reset || r.pending) log("info", "stats.step", { ...r });
  },
};
