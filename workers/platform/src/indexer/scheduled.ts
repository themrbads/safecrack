// Owned by workstream: indexer. Cron entry point (runs every minute; stay under 10 ms CPU).
// The webhook is the fast path; this poll is the safety net that never misses a transaction,
// and it also walks the backfill a page at a time until it reaches the deploy.
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { lockDueRounds, publish } from "./publish";
import { reconcile } from "./reconcile";
import { httpRpc } from "./rpc";
import { syncStep } from "./sync";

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
  try {
    const step = await syncStep({ db: env.DB, rpc, programId: env.PROGRAM_ID }, { maxTx: 20 });
    await publish(env, step.newEvents);
    if (step.forward.applied || step.backfill.applied) {
      log("info", "indexer.step", {
        forward: step.forward,
        backfill: step.backfill,
        events: step.newEvents.length,
      });
    }
  } catch (err) {
    // The cursor only moves after a successful write, so the next tick retries.
    log("error", "indexer.step_failed", { err: String(err) });
  }
  try {
    await publish(env, await lockDueRounds(env.DB, Math.floor(controller.scheduledTime / 1000)));
  } catch (err) {
    log("error", "indexer.lock_failed", { err: String(err) });
  }
  if (new Date(controller.scheduledTime).getUTCMinutes() % 10 === 5) {
    try {
      await reconcile(env.DB, rpc);
    } catch (err) {
      log("error", "indexer.reconcile_failed", { err: String(err) });
    }
  }
}
