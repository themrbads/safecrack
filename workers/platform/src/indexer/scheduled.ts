// Owned by workstream: indexer. Cron entry point (runs every minute; stay under 10 ms CPU and
// 50 subrequests). The webhook is the fast path; this poll is the safety net that never misses
// a transaction, and it also walks the backfill a page at a time until it reaches the deploy.
// Every tenth minute (:05, :15, ...) runs reconcile and the skipped-signature retry instead of
// the sync step, so no single invocation does both.
import { isSubrequestLimit, type CronBudget } from "../lib/cron-budget";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { lockDueRounds, publish } from "./publish";
import { reconcile } from "./reconcile";
import { httpRpc } from "./rpc";
import { eventsOf, retryMissing, syncStep } from "./sync";

/**
 * Sync step: at most 10 transactions + ~3 signature pages = ~13 RPC calls, plus room fan-out.
 * 10 keeps a cold isolate under the 10 ms CPU limit (see the research note's measurements).
 */
const STEP_MAX_TX = 10;
// A recovered transaction uses more D1 calls than one transaction in the batched poll.
// Keep reconciliation below the 50-query limit and leave room for lock publication.
const RECONCILE_MAX_RETRIES = 2;
// lockDueRounds needs one select and, when rounds are due, one write batch.
const LOCK_D1_RESERVE = 2;

export const isReconcileTick = (scheduledTime: number) =>
  new Date(scheduledTime).getUTCMinutes() % 10 === 5;

function logCronError(step: string, error: unknown): void {
  if (isSubrequestLimit(error)) {
    log("warn", "indexer.deferred", { step });
    return;
  }
  log("error", `indexer.${step}_failed`, { err: String(error) });
}

/** Events applied before a failure travel with the error; they are not re-derived later. */
async function publishCarried(env: Env, err: unknown): Promise<void> {
  const events = eventsOf(err);
  if (!events.length) return;
  try {
    await publish(env, events);
  } catch (pubErr) {
    logCronError("publish", pubErr);
  }
}

export async function scheduled(
  controller: ScheduledController,
  env: Env,
  _ctx: ExecutionContext,
  budget?: CronBudget,
): Promise<void> {
  if (!env.RPC_URL) {
    log("warn", "indexer.no_rpc", { hint: "wrangler secret put RPC_URL (Helius devnet URL)" });
    return;
  }
  const rpc = httpRpc(env.RPC_URL, { fetch: budget?.fetch });
  const db = budget?.d1.bind(env.DB, LOCK_D1_RESERVE) ?? env.DB;
  const ensureD1 = budget
    ? (calls: number) => budget.d1.require(calls, LOCK_D1_RESERVE)
    : undefined;
  const deps = { db, rpc, programId: env.PROGRAM_ID, ensureD1 };
  if (isReconcileTick(controller.scheduledTime)) {
    // ~1 getMultipleAccounts per 100 accounts, then bounded D1 recovery work.
    try {
      await reconcile(db, rpc, { ensureD1 });
    } catch (err) {
      logCronError("reconcile", err);
    }
    try {
      const r = await retryMissing(deps, RECONCILE_MAX_RETRIES);
      await publish(env, r.newEvents);
      if (r.deferred) log("warn", "indexer.deferred", { step: "retry_missing" });
      if (r.retried)
        log("info", "indexer.retry_missing", { retried: r.retried, applied: r.applied });
    } catch (err) {
      await publishCarried(env, err);
      logCronError("retry_missing", err);
    }
  } else {
    try {
      const step = await syncStep(deps, { maxTx: STEP_MAX_TX });
      await publish(env, step.newEvents);
      if (step.deferred) log("warn", "indexer.deferred", { step: "step" });
      if (step.forward.applied || step.backfill.applied) {
        log("info", "indexer.step", {
          forward: step.forward,
          backfill: step.backfill,
          events: step.newEvents.length,
        });
      }
    } catch (err) {
      // The cursor moved past everything that was applied, so the next tick carries on.
      await publishCarried(env, err);
      logCronError("step", err);
    }
  }
  try {
    const lockDb = budget?.d1.bind(env.DB) ?? env.DB;
    await publish(env, await lockDueRounds(lockDb, Math.floor(controller.scheduledTime / 1000)));
  } catch (err) {
    logCronError("lock", err);
  }
}
