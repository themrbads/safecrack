// Owned by workstream: solana-extras. The `oracle` cron job (src/jobs.ts).
// Budget: runs on minute % 5 === 2 only (the stats rollup uses 4, the indexer's reconcile 5/0);
// 1 D1 read (last good prices) + 1 RPC call + 1 D1 batch = 3 subrequests and 2 row writes per run, about 576 writes a day.
import type { Job } from "../jobs";
import { httpRpc } from "../indexer/rpc";
import { log } from "../lib/log";
import { oraclePanelOn } from "../solana-extras/flags";
import { checkOracles } from "./store";

export const ORACLE_SUBREQUESTS = 3;
export const isOracleTick = (at: number) => new Date(at).getUTCMinutes() % 5 === 2;

export const oracleJob: Job = {
  name: "oracle",
  async run(env, _ctx, at, budget) {
    if (!oraclePanelOn(env) || !isOracleTick(at)) return;
    if (!env.RPC_URL) {
      log("warn", "oracle.no_rpc");
      return;
    }
    const r = await checkOracles(
      env.DB,
      httpRpc(env.RPC_URL, { fetch: budget?.fetch }),
      Math.floor(at / 1000),
    );
    log("info", "oracle.checked", {
      rpcFailed: r.rpcFailed,
      feeds: r.rows.map((x) => `${x.symbol}:${x.read_state}`).join(","),
    });
  },
};
