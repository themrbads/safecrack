// Owned by workstream: profiles-stats. The `stats-rollup` cron job (registered in src/jobs.ts).
import type { Job } from "../jobs";
import type { CronBudget } from "../lib/cron-budget";
import { log } from "../lib/log";
import { rollupStep } from "./rollup";

/** Minutes past the hour (mod 10) when the catch-up pass runs: not on the indexer's reconcile tick. */
const CATCH_UP_MINUTE = 9;
const ROLLUP_MINUTE = 4;
/** A feed page costs no extra D1 calls, only a longer IN list. */
const CRON_FEED_PAGE = 50;
const CRON_TICKET_PAGE = 16;
/** Vaults per tick. Pages are bounded by IN lists and batches, not by extra calls. */
const CRON_ROUND_PAGE = 3;
/**
 * D1 calls one tick can make (a batch is one): cursor read, reset after a rebuild, feed and
 * queue batch, lookups batch, round metadata batch, tickets and prices batch, final write batch,
 * then a refold's select, ledger read and write. 10 in all.
 */
const RESERVE = 10;
/** A refold costs three calls. It only runs when that much budget is left. */
const REFOLD_CALLS = 3;

export const statsRollupJob: Job = {
  name: "stats-rollup",
  due: (minute) => minute % 5 === ROLLUP_MINUTE,
  // A tick skipped for budget is redone on a later one: the catch-up pass has no other trigger.
  catchUp: (minute) => minute % 5 === ROLLUP_MINUTE,
  async run(env, _ctx, scheduledTime, budget?: CronBudget) {
    if (env.FEATURE_PROFILES !== "on") return;
    const minute = new Date(scheduledTime).getUTCMinutes();
    if (minute % 5 !== ROLLUP_MINUTE) return;
    budget?.d1.require(RESERVE);
    const r = await rollupStep(env.DB, {
      now: Math.floor(scheduledTime / 1000),
      catchUp: minute % 10 === CATCH_UP_MINUTE,
      pageSize: CRON_FEED_PAGE,
      ticketPage: CRON_TICKET_PAGE,
      roundPage: CRON_ROUND_PAGE,
      canRefold: budget ? () => budget.d1.remaining >= REFOLD_CALLS : undefined,
    });
    if (r.facts || r.reset || r.pending) log("info", "stats.step", { ...r });
  },
};
