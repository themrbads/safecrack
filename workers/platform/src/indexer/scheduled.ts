// Owned by workstream: indexer. Cron entry point (runs every minute; stay under 10 ms CPU and
// 50 subrequests). The webhook is the fast path; this poll is the safety net that never misses
// a transaction, and it also walks the backfill a page at a time until it reaches the deploy.
// Every tenth minute (:05, :15, ...) runs reconcile and the skipped-signature retry instead of
// the sync step, so no single invocation does both.
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { lockDueRounds, publish } from "./publish";
import { reconcile } from "./reconcile";
import { httpRpc } from "./rpc";
import { retryMissing, syncStep } from "./sync";

/**
 * Sync step: at most 10 transactions + ~3 signature pages = ~13 RPC calls, plus room fan-out.
 * 10 keeps a cold isolate under the 10 ms CPU limit (see the research note's measurements).
 */
const STEP_MAX_TX = 10;

export const isReconcileTick = (scheduledTime: number) =>
  new Date(scheduledTime).getUTCMinutes() % 10 === 5;

export async function scheduled(
  controller: ScheduledController,
  env: Env,
  _ctx: ExecutionContext,
): Promise<void> {
  if (!env.RPC_URL) {
    log("warn", "indexer.no_rpc", { hint: "wrangler secret put RPC_URL (Helius devnet URL)" });
    return;
  }
  const rpc = httpRpc(env.RPC_URL);
  const deps = { db: env.DB, rpc, programId: env.PROGRAM_ID };
  if (isReconcileTick(controller.scheduledTime)) {
    // ~1 getMultipleAccounts per 100 accounts + up to 5 retried transactions.
    try {
      await reconcile(env.DB, rpc);
    } catch (err) {
      log("error", "indexer.reconcile_failed", { err: String(err) });
    }
    try {
      const r = await retryMissing(deps);
      await publish(env, r.newEvents);
      if (r.retried)
        log("info", "indexer.retry_missing", { retried: r.retried, applied: r.applied });
    } catch (err) {
      log("error", "indexer.retry_missing_failed", { err: String(err) });
    }
  } else {
    try {
      const step = await syncStep(deps, { maxTx: STEP_MAX_TX });
      await publish(env, step.newEvents);
      if (step.forward.applied || step.backfill.applied) {
        log("info", "indexer.step", {
          forward: step.forward,
          backfill: step.backfill,
          events: step.newEvents.length,
        });
      }
    } catch (err) {
      // The cursor moved past everything that was applied, so the next tick carries on.
      log("error", "indexer.step_failed", { err: String(err) });
    }
  }
  try {
    await publish(env, await lockDueRounds(env.DB, Math.floor(controller.scheduledTime / 1000)));
  } catch (err) {
    log("error", "indexer.lock_failed", { err: String(err) });
  }
}
