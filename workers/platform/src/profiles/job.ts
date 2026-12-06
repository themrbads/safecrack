// Owned by workstream: profiles-stats. The `stats-rollup` cron job (registered in src/jobs.ts).
import type { Job } from "../jobs";
import { log } from "../lib/log";
import { rollupStep } from "./rollup";

/** Minutes past the hour (mod 10) when the catch-up pass runs: not on the indexer's reconcile tick. */
const CATCH_UP_MINUTE = 9;
const ROLLUP_MINUTE = 4;
/** A feed page costs no extra D1 calls, only a longer IN list. */
const CRON_FEED_PAGE = 50;
const CRON_TICKET_PAGE = 16;
/** Vaults per tick. With the fixed reads, a tick makes at most 8 D1 calls (a batch is one). */
const CRON_ROUND_PAGE = 3;

export const statsRollupJob: Job = {
  name: "stats-rollup",
  async run(env, _ctx, scheduledTime) {
    if (env.FEATURE_PROFILES !== "on") return;
    const minute = new Date(scheduledTime).getUTCMinutes();
    if (minute % 5 !== ROLLUP_MINUTE) return;
    const r = await rollupStep(env.DB, {
      now: Math.floor(scheduledTime / 1000),
      catchUp: minute % 10 === CATCH_UP_MINUTE,
      pageSize: CRON_FEED_PAGE,
      ticketPage: CRON_TICKET_PAGE,
      roundPage: CRON_ROUND_PAGE,
    });
    if (r.facts || r.reset || r.pending) log("info", "stats.step", { ...r });
  },
};
