// Web Push, send side. Pushes wait in `push_outbox`; the PushSender Durable Object drains it on
// an alarm (a DO alarm has 30 s of CPU, not the 10 ms of a free Worker request). The cron job
// `push-outbox` is the fallback: it drains a couple of overdue rows and wakes the DO.
// ADR 0014 has the numbers.
import { DurableObject } from "cloudflare:workers";
import { nowSecs } from "../lib/db";
import type { CronBudget } from "../lib/cron-budget";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import type { CallBudget } from "./budget";
import type { PushPayload } from "./push";
import { b64urlEncode, type SendResult, sendPush, type VapidKeys } from "./webpush";

/** Seconds to wait after the 1st, 2nd and 3rd failed attempt; a 4th failure drops the push. */
export const BACKOFF = [60, 300, 1800] as const;
/** A subscription failing this many times in a row is deleted. */
export const MAX_SUB_FAILURES = 5;
/** Rows per DO alarm: stays well under 50 subrequests (each push is one fetch). */
export const ALARM_BATCH = 25;
/** Rows the cron fallback may send itself, sized by the measured CPU per push (ADR 0014). */
export const CRON_BATCH = 2;
/** Push services keep an undelivered push this long. */
const TTL_SECS = 6 * 3600;

interface OutboxRow {
  id: number;
  endpoint: string;
  payload: string;
  urgent: number;
  attempts: number;
  p256dh: string | null;
  auth: string | null;
}

/** The kill switch: both flags must be exactly "on". */
export const pushEnabled = (env: Env): boolean =>
  env.FEATURE_NOTIFICATIONS === "on" && env.FEATURE_PUSH === "on";

export function vapidKeys(env: Env): VapidKeys | null {
  // No default subject: the push services use it to reach us about abuse, so a missing or
  // malformed one means push stays off rather than sending under a made-up identity.
  const subject = env.VAPID_SUBJECT;
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !subject) return null;
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/[^\s/]+.*)$/.test(subject)) return null;
  return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject };
}

async function topicFor(tag: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(tag));
  return b64urlEncode(new Uint8Array(h)).slice(0, 32);
}

export interface DrainResult {
  sent: number;
  gone: number;
  retried: number;
  dropped: number;
  /** More rows are already due. */
  more: boolean;
  /** Unix seconds of the next not-yet-due row, if any. */
  nextAt: number | null;
}

/** Sends up to `limit` due pushes and records each outcome. Safe to run twice at once:
 *  a row is deleted or rescheduled by id, so the worst case is one duplicate push. */
export async function drainOutbox(
  env: Env,
  now: number,
  limit: number,
  send?: typeof fetch,
): Promise<DrainResult> {
  const out: DrainResult = { sent: 0, gone: 0, retried: 0, dropped: 0, more: false, nextAt: null };
  const keys = pushEnabled(env) ? vapidKeys(env) : null;
  if (!keys) return out;
  const due = await env.DB.prepare(
    `SELECT o.id, o.endpoint, o.payload, o.urgent, o.attempts, s.p256dh, s.auth
     FROM push_outbox o LEFT JOIN push_subscriptions s ON s.endpoint = o.endpoint
     WHERE o.next_at <= ? ORDER BY o.urgent DESC, o.next_at LIMIT ?`,
  )
    .bind(now, limit + 1)
    .all<OutboxRow>();
  const rows = due.results.slice(0, limit);
  out.more = due.results.length > limit;

  const results = await Promise.all(
    rows.map(async (r): Promise<{ row: OutboxRow; result: SendResult | "orphan" }> => {
      if (!r.p256dh || !r.auth) return { row: r, result: "orphan" };
      try {
        const payload = JSON.parse(r.payload) as PushPayload;
        const { result, status } = await sendPush(
          keys,
          { endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth },
          r.payload,
          {
            ttl: TTL_SECS,
            urgency: r.urgent ? "high" : "normal",
            topic: await topicFor(payload.tag),
            now,
            fetch: send,
          },
        );
        // Status only: the endpoint is a secret capability and is never logged.
        if (result === "drop") log("warn", "push.rejected", { status });
        return { row: r, result };
      } catch (err) {
        log("warn", "push.send_failed", { err: String(err) });
        return { row: r, result: "drop" };
      }
    }),
  );

  const db = env.DB;
  const stmts: D1PreparedStatement[] = [];
  const goneEndpoints = new Set<string>();
  for (const { row, result } of results) {
    if (result === "sent") {
      out.sent++;
      stmts.push(db.prepare("DELETE FROM push_outbox WHERE id = ?").bind(row.id));
      stmts.push(
        db
          .prepare(
            "UPDATE push_subscriptions SET last_ok_at = ?, fail_count = 0 WHERE endpoint = ?",
          )
          .bind(now, row.endpoint),
      );
    } else if (result === "gone" || result === "orphan") {
      out.gone++;
      goneEndpoints.add(row.endpoint);
    } else if (result === "retry" && row.attempts < BACKOFF.length) {
      out.retried++;
      stmts.push(
        db
          .prepare("UPDATE push_outbox SET attempts = attempts + 1, next_at = ? WHERE id = ?")
          .bind(now + (BACKOFF[row.attempts] ?? 1800), row.id),
      );
    } else {
      out.dropped++;
      stmts.push(db.prepare("DELETE FROM push_outbox WHERE id = ?").bind(row.id));
      stmts.push(
        db
          .prepare("UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE endpoint = ?")
          .bind(row.endpoint),
      );
      stmts.push(
        db
          .prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND fail_count >= ?")
          .bind(row.endpoint, MAX_SUB_FAILURES),
      );
    }
  }
  for (const endpoint of goneEndpoints) {
    stmts.push(db.prepare("DELETE FROM push_outbox WHERE endpoint = ?").bind(endpoint));
    stmts.push(db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(endpoint));
  }
  if (stmts.length) await db.batch(stmts);
  if (!out.more) {
    const next = await db
      .prepare("SELECT MIN(next_at) AS at FROM push_outbox")
      .first<{ at: number | null }>();
    out.nextAt = next?.at ?? null;
  }
  return out;
}

/** One instance ("push") drains the outbox on alarms. */
export class PushSender extends DurableObject<Env> {
  /** Make sure an alarm fires at or before `at` (unix seconds). */
  async kick(at: number): Promise<void> {
    const want = Math.max(at * 1000, Date.now());
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > want) await this.ctx.storage.setAlarm(want);
  }

  async alarm(): Promise<void> {
    // Kill switch: with the flags off nothing is sent and no alarm is set again. The queue is
    // cleared, so turning push back on later doesn't release hours-old alerts.
    if (!pushEnabled(this.env)) {
      await this.env.DB.prepare("DELETE FROM push_outbox").run();
      return;
    }
    if (!vapidKeys(this.env)) return; // misconfigured: the rows wait, nothing loops
    const r = await drainOutbox(this.env, nowSecs(), ALARM_BATCH);
    if (r.more) await this.ctx.storage.setAlarm(Date.now() + 1000);
    else if (r.nextAt !== null)
      await this.ctx.storage.setAlarm(Math.max(r.nextAt * 1000, Date.now() + 1000));
  }
}

/** Wake the sender for a push due at `at`. Falls back to the cron job if the DO is unreachable. */
export async function kickSender(env: Env, at: number): Promise<void> {
  if (!env.PUSH_SENDER || !pushEnabled(env)) return;
  try {
    await env.PUSH_SENDER.get(env.PUSH_SENDER.idFromName("push")).kick(at);
  } catch (err) {
    log("warn", "push.kick_failed", { err: String(err) });
  }
}

/** Cron fallback: if pushes are overdue by 2+ minutes the DO missed them; send a few and wake it. */
export async function pushOutboxJob(
  env: Env,
  now: number,
  budget?: CallBudget,
  cronBudget?: CronBudget,
): Promise<void> {
  if (!pushEnabled(env) || !vapidKeys(env)) return;
  // Leave delivery attempts untouched when the indexer used the remaining allowance.
  if (cronBudget && cronBudget.remaining < CRON_BATCH) return;
  // 1 check, then at most: 1 read, CRON_BATCH sends, 1 write, 1 next-due read, 1 kick.
  if (budget && budget.left < CRON_BATCH + 5) return;
  budget?.spend();
  const overdue = await env.DB.prepare("SELECT id FROM push_outbox WHERE next_at <= ? LIMIT 1")
    .bind(now - 120)
    .first();
  if (!overdue) return;
  budget?.spend(CRON_BATCH + 4);
  const r = await drainOutbox(env, now, CRON_BATCH, cronBudget?.fetch);
  if (r.more || r.nextAt !== null) await kickSender(env, r.nextAt ?? now);
}
