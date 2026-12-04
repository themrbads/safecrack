// Owned by workstream: moderation. Data retention (F17.7.07, docs/adr/0013 decision 6).
// One job in src/jobs.ts. It runs once an hour (minute 17 of the minute cron) and deletes in
// pages of PAGE rows per table, so a tick stays to about 8 D1 calls. It is idempotent: a second
// run finds nothing new.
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
const ADAPTER_PAGE = 200;
const RUN_AT_MINUTE = 17;

export async function runRetention(
  env: Env,
  now = Math.floor(Date.now() / 1000),
): Promise<Record<string, number>> {
  const changes = (r: D1Result) => r.meta.changes ?? 0;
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
    // Held content nobody reviewed in 14 days: log it, then close its queue row (the adapter
    // drops the content below). Both statements pick the same rows, the log first.
    env.DB.prepare(
      `INSERT INTO mod_log (actor, action, target_kind, target_id, target_wallet, scope, reason, created_at)
       SELECT 'retention', 'held_expired', target_kind, target_id, author, scope, 'retention', ?3
       FROM report_targets WHERE status = 'open' AND held = 1 AND first_at < ?1 LIMIT ?2`,
    ).bind(now - RETENTION.heldContent, PAGE, now),
    env.DB.prepare(
      `UPDATE report_targets SET status = 'actioned', handled_by = 'retention', handled_at = ?3, open_reports = 0
       WHERE (target_kind, target_id) IN (
         SELECT target_kind, target_id FROM report_targets WHERE status = 'open' AND held = 1 AND first_at < ?1 LIMIT ?2)`,
    ).bind(now - RETENTION.heldContent, PAGE, now),
    env.DB.prepare("DELETE FROM mod_pauses WHERE until < ?1").bind(now),
  ]);
  const out: Record<string, number> = {
    reports: changes(results[0] as D1Result),
    reportTargets: changes(results[1] as D1Result),
    removedText: changes(results[2] as D1Result),
    modLog: changes(results[3] as D1Result),
    heldClosed: changes(results[5] as D1Result),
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

export const retentionJob = {
  name: "safety-retention",
  async run(env: Env, _ctx: ExecutionContext, scheduledTime: number): Promise<void> {
    await retryHeld(env); // held items whose queue write failed earlier (no D1 call when none)
    if (new Date(scheduledTime).getUTCMinutes() !== RUN_AT_MINUTE) return;
    const out = await runRetention(env, Math.floor(scheduledTime / 1000));
    if (Object.values(out).some((n) => n > 0)) log("info", "safety.retention", out);
  },
};
