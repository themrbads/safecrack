// Owned by workstream: insights. The crowd rollup as a cron job (src/jobs.ts).
import type { Job } from "../jobs";
import { log } from "../lib/log";
import { insightsOn } from "./flag";
import { runCrowdRollup } from "./rollup";

/** Sweep on minute 7, 17, 27...: after reconcile (minute 5, 15...) has had its say. */
export const isSweepTick = (at: number) => new Date(at).getUTCMinutes() % 10 === 7;

export const crowdRollupJob: Job = {
  name: "insights.crowd",
  due: (minute) => minute !== 17 && minute % 5 === 2,
  async run(env, _ctx, at) {
    if (!insightsOn(env)) return;
    const r = await runCrowdRollup(env.DB, Math.floor(at / 1000), { sweep: isSweepTick(at) });
    if (r.rounds) log("info", "insights.rollup", { ...r });
  },
};
