// Owned by workstream: moderation. Data retention (F17.7.07, docs/adr/0013 decision 6).
// One job in src/jobs.ts. It runs once an hour (minute 17 of the minute cron) and deletes in
// pages of PAGE rows per table, so a tick stays to about 8 D1 calls. It is idempotent: a second
// run finds nothing new.
import type { Job } from "../jobs";
import type { CronBudget } from "../lib/cron-budget";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { contentAdapters } from "./registry";
import { retryHeld } from ".";

const DAY = 86_400;
/** How long each kind of data is kept, in seconds. */
export const RETENTION = {
  closedReports: 180 * DAY,
  removedText: 30 * DAY,
  modLog: 365 * DAY,
  heldContent: 14 * DAY,
  deletedBodies: 30 * DAY,
} as const;
export const PAGE = 500;
/** Held, still open and past the 14 days (?1 cutoff, ?2 page size). Ordered so the LIMIT picks the same rows in every statement. */
const HELD_EXPIRED =
  "status = 'open' AND held = 1 AND first_at < ?1 ORDER BY first_at, target_kind, target_id LIMIT ?2";
const ADAPTER_PAGE = 200;
const RUN_AT_MINUTE = 17;

export async function runRetention(
  env: Env,
  now = Math.floor(Date.now() / 1000),
): Promise<Record<string, number>> {
  const changes = (r: D1Result) => r.meta.changes ?? 0;
  const held = now - RETENTION.heldContent;
  const results = await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM reports WHERE id IN (
         SELECT id FROM reports WHERE status != 'open' AND handled_at < ?1 LIMIT ?2)`,
    ).bind(now - RETENTION.closedReports, PAGE),
    env.DB.prepare(
      `DELETE FROM report_targets WHERE (target_kind, target_id) IN (
         SELECT target_kind, target_id FROM report_targets WHERE status != 'open' AND handled_at < ?1 LIMIT ?2)`,
    ).bind(now - RETENTION.closedReports, PAGE),
    env.DB.prepare(
      `UPDATE sanctions SET snapshot = NULL WHERE id IN (
         SELECT id FROM sanctions WHERE snapshot IS NOT NULL AND created_at < ?1 LIMIT ?2)`,
    ).bind(now - RETENTION.removedText, PAGE),
    env.DB.prepare(
      "DELETE FROM mod_log WHERE id IN (SELECT id FROM mod_log WHERE created_at < ?1 LIMIT ?2)",
    ).bind(now - RETENTION.modLog, PAGE),
    env.DB.prepare("DELETE FROM mod_pauses WHERE until < ?1").bind(now),
    // Held content nobody reviewed in 14 days: the adapter drops it below. Log it, credit and
    // close its reports (so the reporters can report again and the rows get pruned later), then
    // close the queue row. All four statements pick the same rows: the selection only depends
    // on report_targets, which changes last, and it is ordered so the LIMIT is stable.
    env.DB.prepare(
      `INSERT INTO mod_log (actor, action, target_kind, target_id, target_wallet, scope, reason, created_at)
       SELECT 'retention', 'held_expired', target_kind, target_id, author, scope, 'retention', ?3
       FROM report_targets WHERE ${HELD_EXPIRED}`,
    ).bind(held, PAGE, now),
    env.DB.prepare(
      `INSERT INTO reporter_stats (wallet, actioned, updated_at)
       SELECT reporter, COUNT(*), ?3 FROM reports
       WHERE status = 'open' AND reporter != 'system' AND (target_kind, target_id) IN (
         SELECT target_kind, target_id FROM report_targets WHERE ${HELD_EXPIRED})
       GROUP BY reporter
       ON CONFLICT (wallet) DO UPDATE SET actioned = actioned + excluded.actioned, updated_at = excluded.updated_at`,
    ).bind(held, PAGE, now),
    env.DB.prepare(
      `UPDATE reports SET status = 'actioned', handled_by = 'retention', handled_at = ?3
       WHERE status = 'open' AND (target_kind, target_id) IN (
         SELECT target_kind, target_id FROM report_targets WHERE ${HELD_EXPIRED})`,
    ).bind(held, PAGE, now),
    env.DB.prepare(
      `UPDATE report_targets SET status = 'actioned', handled_by = 'retention', handled_at = ?3, open_reports = 0
       WHERE (target_kind, target_id) IN (
         SELECT target_kind, target_id FROM report_targets WHERE ${HELD_EXPIRED})`,
    ).bind(held, PAGE, now),
  ]);
  const out: Record<string, number> = {
    reports: changes(results[0] as D1Result),
    reportTargets: changes(results[1] as D1Result),
    removedText: changes(results[2] as D1Result),
    modLog: changes(results[3] as D1Result),
    heldClosed: changes(results[results.length - 1] as D1Result),
  };
  const cutoffs = {
    removed: now - RETENTION.removedText,
    held: now - RETENTION.heldContent,
    deleted: now - RETENTION.deletedBodies,
  };
  for (const [kind, adapter] of contentAdapters()) {
    if (!adapter.prune) continue;
    try {
      out[`prune:${kind}`] = await adapter.prune(env, cutoffs, ADAPTER_PAGE);
    } catch (err) {
      log("error", "safety.prune_failed", { kind, err: String(err) });
    }
  }
  return out;
}

/** The delete batch, the adapter pages and the held-item queue around them. */
const RETENTION_CALLS = 8;

export const retentionJob: Job = {
  name: "safety-retention",
  // The held retry runs every tick; a deferred hourly pass is caught up on a later tick.
  catchUp: (minute) => minute === RUN_AT_MINUTE,
  async run(
    env: Env,
    _ctx: ExecutionContext,
    scheduledTime: number,
    budget?: CronBudget,
  ): Promise<void> {
    await retryHeld(env); // held items whose queue write failed earlier (no D1 call when none)
    if (new Date(scheduledTime).getUTCMinutes() !== RUN_AT_MINUTE) return;
    budget?.d1.require(RETENTION_CALLS);
    const out = await runRetention(env, Math.floor(scheduledTime / 1000));
    if (Object.values(out).some((n) => n > 0)) log("info", "safety.retention", out);
  },
};
