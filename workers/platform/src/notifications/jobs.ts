// The notifications cron job: one entry in src/jobs.ts that runs these steps in order. Each tick
// stays inside the free budget (10 ms CPU, 50 subrequests): fan-out sends a page of 5, the others
// touch a few rows, and every step starts with one cheap "is there work?" read.
//   1. fanout    pending event fan-outs (new vault, results, bell followers)
//   2. outbox    cron fallback for pushes the PushSender alarm missed
//   3. digest    one recap push a day for players in digest mode
//   4. weekly    Monday 08:00 UTC: one weekly_summary per player who played last week
//   5. retention daily: delete read rows over 30 days and all rows over 90 days, 500 at a time
import type { NotificationSettings } from "@safecrack/shared";
import type { Job } from "../jobs";
import { Budget, type CallBudget } from "./budget";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { type FanoutPage, type FanoutPlan, runFanout } from "./events";
import { CRON_BATCH, kickSender, pushOutboxJob } from "./sender";
import { deliverNotification, isTransientError, settingsFromRow } from "./notify";
import { enqueuePush, unixDay } from "./push";

const DAY = 86400;
export const READ_KEEP_DAYS = 30;
export const ALL_KEEP_DAYS = 90;
export const RETENTION_BATCH = 500;
export const WEEKLY_PAGE = 8;
export const DIGEST_PAGE = 8;
/** Local hour (24 h clock) the daily recap goes out. */
export const DIGEST_HOUR = 9;
/** What pushOutboxJob needs to run: its check, a read, CRON_BATCH sends, a write, a read, a kick. */
const CRON_OUTBOX_CALLS = CRON_BATCH + 5;
/** Digest: the player read (1), then per player 4, and a final kick (1). Two players fit. */
export const DIGEST_CALLS = 10;

interface JobRow {
  cursor: string | null;
  period: string | null;
  status: string | null;
  attempts?: number;
  requeues?: number;
}
const getJob = (env: Env, name: string) =>
  env.DB.prepare("SELECT cursor, period, status FROM notification_jobs WHERE name = ?")
    .bind(name)
    .first<JobRow>();
const putJob = (env: Env, name: string, j: JobRow, now: number) =>
  env.DB.prepare(
    `INSERT INTO notification_jobs (name, cursor, period, status, attempts, requeues, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET cursor = excluded.cursor, period = excluded.period,
       status = excluded.status, attempts = excluded.attempts, requeues = excluded.requeues,
       updated_at = excluded.updated_at`,
  )
    .bind(name, j.cursor, j.period, j.status, j.attempts ?? 0, j.requeues ?? 0, now)
    .run();

/** Subrequests the notifications job may use in one cron tick (the whole Worker has 50). */
export const NOTIFY_CALLS = 15;
/** Consecutive failed pages before a fan-out plan is parked as `failed`. */
export const MAX_ATTEMPTS = 5;
/** A parked plan is tried again after this long, up to MAX_REQUEUES times, then left for retention. */
export const REQUEUE_AFTER_SECS = 3600;
export const MAX_REQUEUES = 3;

/** Step 1: one page of the oldest pending fan-out. Returns true if it did any work. */
export async function fanoutStep(
  env: Env,
  now: number,
  budget: CallBudget = new Budget(NOTIFY_CALLS),
): Promise<boolean> {
  // Row read, page read, cursor write, and room for at least one notification.
  if (env.FEATURE_NOTIFICATIONS !== "on" || budget.left < 7) return false;
  // The row read and the cursor write are paid up front, so the page can't spend them.
  budget.spend(2);
  const row = await env.DB.prepare(
    `SELECT name, cursor, period, status, attempts, requeues FROM notification_jobs
     WHERE name LIKE 'fanout:%'
       AND (status = 'pending' OR (status = 'failed' AND requeues < ? AND updated_at <= ?))
     ORDER BY updated_at LIMIT 1`,
  )
    .bind(MAX_REQUEUES, now - REQUEUE_AFTER_SECS)
    .first<{
      name: string;
      cursor: string;
      period: string;
      status: string;
      attempts: number;
      requeues: number;
    }>();
  if (!row) return false;
  // A parked plan that is due gets a fresh set of attempts.
  const retrying = row.status === "failed";
  const requeues = row.requeues + (retrying ? 1 : 0);
  const priorAttempts = retrying ? 0 : row.attempts;
  const from = row.cursor ?? "";
  let page: FanoutPage;
  try {
    page = await runFanout(env, JSON.parse(row.period) as FanoutPlan, from, budget, now);
  } catch (err) {
    const transient = isTransientError(err);
    log(transient ? "warn" : "error", "notifications.fanout_failed", {
      plan: row.name,
      transient,
      err: String(err),
    });
    page = { cursor: from, failed: !transient, transient };
  }
  // An error leaves the cursor before the failing notification (dedupe keys make the retry
  // safe). Progress resets the count; a page stuck on the same spot parks the plan. A transient
  // stop (the shared subrequest limit, D1 or network trouble) is not the plan's fault: the cursor
  // stays, the attempts stay, and the next tick tries again.
  const stuck = page.failed && page.cursor === from;
  const attempts = page.transient
    ? priorAttempts
    : page.failed
      ? stuck
        ? priorAttempts + 1
        : 1
      : 0;
  const parked = attempts >= MAX_ATTEMPTS;
  if (parked)
    log("error", "notifications.fanout_parked", {
      plan: row.name,
      requeues,
      final: requeues >= MAX_REQUEUES,
    });
  await putJob(
    env,
    row.name,
    {
      cursor: page.cursor ?? from,
      period: row.period,
      status: parked
        ? "failed"
        : page.cursor === null && !page.failed && !page.transient
          ? "done"
          : "pending",
      attempts,
      requeues,
    },
    now,
  );
  return true;
}

/** Monday 00:00 UTC of the week containing `now`, in unix days. */
export function weekStartDay(now: number): number {
  const d = Math.floor(now / DAY);
  return d - ((d + 3) % 7); // 1970-01-01 was a Thursday
}
const dayString = (unixDays: number) => new Date(unixDays * DAY * 1000).toISOString().slice(0, 10);

/** Step 4: the weekly summary for the week that ended Sunday night. */
export async function weeklyStep(
  env: Env,
  now: number,
  budget: CallBudget = new Budget(NOTIFY_CALLS),
): Promise<boolean> {
  if (env.FEATURE_NOTIFICATIONS !== "on") return false;
  const start = weekStartDay(now);
  if (now < start * DAY + 8 * 3600) return false; // before Monday 08:00 UTC
  // Job row, page, streaks, cursor write, a sender kick and room for one notification.
  if (budget.left < 8) return false;
  budget.spend();
  const key = dayString(start);
  const job = await getJob(env, "weekly_summary");
  if (job?.period === key && job.status === "done") return false;
  const cursor = job?.period === key ? (job.cursor ?? "") : "";
  const from = dayString(start - 7);
  const to = dayString(start - 1);
  let rows: { wallet: string; tickets: number; calls: number; correct: number }[];
  budget.spend();
  try {
    rows = (
      await env.DB.prepare(
        `SELECT wallet, SUM(tickets) AS tickets, SUM(calls) AS calls, SUM(correct) AS correct
         FROM player_stats_daily WHERE day >= ? AND day <= ? AND wallet > ?
         GROUP BY wallet ORDER BY wallet LIMIT ?`,
      )
        .bind(from, to, cursor, WEEKLY_PAGE)
        .all<{ wallet: string; tickets: number; calls: number; correct: number }>()
    ).results;
  } catch {
    // player_stats_daily isn't deployed yet (profiles-stats): remember, send nothing.
    budget.spend();
    await putJob(env, "weekly_summary", { cursor: "", period: key, status: "partial" }, now);
    return false;
  }
  let streaks = new Map<string, number>();
  if (rows.length) {
    budget.spend();
    try {
      const s = await env.DB.prepare(
        `SELECT wallet, best_streak FROM player_stats WHERE wallet IN (${rows.map(() => "?").join(",")})`,
      )
        .bind(...rows.map((r) => r.wallet))
        .all<{ wallet: string; best_streak: number }>();
      streaks = new Map(s.results.map((r) => [r.wallet, r.best_streak]));
    } catch {
      // streaks are optional in the text
    }
  }
  const kicks: number[] = [];
  let sent = 0;
  for (const r of rows) {
    if (budget.left < 4) break; // read, write, push rows, and the kick below
    const pct = r.calls ? Math.round((r.correct / r.calls) * 100) : 0;
    const best = streaks.get(r.wallet);
    await deliverNotification(
      env,
      {
        kind: "weekly_summary",
        to: r.wallet,
        dedupeKey: `weekly:${key}`,
        data: {
          text: `${r.tickets} ticket${r.tickets === 1 ? "" : "s"}, ${pct}% of calls right${best ? `, best streak ${best}` : ""}`,
        },
      },
      now,
      { calls: budget, kicks },
    );
    sent++;
  }
  if (kicks.length) {
    budget.spend();
    await kickSender(env, Math.min(...kicks));
  }
  const done = sent === rows.length && rows.length < WEEKLY_PAGE;
  budget.spend();
  await putJob(
    env,
    "weekly_summary",
    {
      cursor: rows[sent - 1]?.wallet ?? cursor,
      period: key,
      status: done ? "done" : "running",
    },
    now,
  );
  return sent > 0;
}

/** Step 3: players in digest mode get one push at 09:00 local with what they missed. */
export async function digestStep(
  env: Env,
  now: number,
  budget: CallBudget = new Budget(NOTIFY_CALLS),
): Promise<boolean> {
  if (env.FEATURE_NOTIFICATIONS !== "on" || env.FEATURE_PUSH !== "on") return false;
  if (budget.left < 6) return false;
  budget.spend();
  const { results } = await env.DB.prepare(
    `SELECT * FROM notification_settings
     WHERE digest = 1 AND (last_digest_at IS NULL OR last_digest_at < ?)
       AND (((? / 3600) + tz_offset / 60 + 24 * 400) % 24) = ? LIMIT ?`,
  )
    .bind(now - 20 * 3600, Math.floor(now), DIGEST_HOUR, DIGEST_PAGE)
    .all<
      { wallet: string; last_digest_at: number | null } & Parameters<typeof settingsFromRow>[0] &
        object
    >();
  const kicks: number[] = [];
  let handled = 0;
  for (const r of results) {
    // Per player: inbox count, last_digest_at write, device read, outbox write; then one kick.
    if (budget.left < 5) break;
    budget.spend(2);
    handled++;
    const since = r.last_digest_at ?? now - DAY;
    const n = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM notifications WHERE wallet = ? AND read_at IS NULL AND updated_at > ?",
    )
      .bind(r.wallet, since)
      .first<{ n: number }>();
    await env.DB.prepare("UPDATE notification_settings SET last_digest_at = ? WHERE wallet = ?")
      .bind(now, r.wallet)
      .run();
    if (!n?.n) continue;
    const settings: NotificationSettings = settingsFromRow(r);
    await enqueuePush(
      env,
      {
        id: null,
        wallet: r.wallet,
        kind: "system",
        groupKey: "digest",
        count: 1,
        title: "Your daily recap",
        body: `${n.n} new in your inbox`,
        url: "/notifications",
        urgent: false,
      },
      { settings, channels: new Set(["push"]), pushesToday: 0, now, calls: budget, kicks },
    );
  }
  if (kicks.length) {
    budget.spend();
    await kickSender(env, Math.min(...kicks));
  }
  return handled > 0;
}

/** Step 5: runs once a day; deletes 500 rows per statement and carries on next tick until done. */
export async function retentionStep(
  env: Env,
  now: number,
  budget: CallBudget = new Budget(NOTIFY_CALLS),
): Promise<boolean> {
  if (env.FEATURE_NOTIFICATIONS !== "on" || budget.left < 3) return false;
  budget.spend(3); // job row, delete batch, job row write
  const today = String(unixDay(now));
  const job = await getJob(env, "retention");
  if (job?.period === today && job.status === "done") return false;
  const db = env.DB;
  const read = now - READ_KEEP_DAYS * DAY;
  const all = now - ALL_KEEP_DAYS * DAY;
  const [a, b, c, d, e] = await db.batch([
    db
      .prepare(
        `DELETE FROM notifications WHERE id IN (
           SELECT id FROM notifications WHERE read_at IS NOT NULL AND updated_at < ? LIMIT ?)`,
      )
      .bind(read, RETENTION_BATCH),
    db
      .prepare(
        `DELETE FROM notifications WHERE id IN (
           SELECT id FROM notifications WHERE updated_at < ? LIMIT ?)`,
      )
      .bind(all, RETENTION_BATCH),
    db
      .prepare(
        `DELETE FROM notification_keys WHERE (wallet, dedupe_key) IN (
           SELECT wallet, dedupe_key FROM notification_keys WHERE created_at < ? LIMIT ?)`,
      )
      .bind(all, RETENTION_BATCH),
    db.prepare("DELETE FROM notification_counters WHERE day < ?").bind(unixDay(now) - 7),
    db
      .prepare(
        `DELETE FROM notification_jobs WHERE name LIKE 'fanout:%' AND status IN ('done', 'failed') AND updated_at < ?`,
      )
      .bind(now - 7 * DAY),
  ]);
  const more = [a, b, c].some((r) => (r?.meta.changes ?? 0) >= RETENTION_BATCH);
  await putJob(
    env,
    "retention",
    { cursor: null, period: today, status: more ? "running" : "done" },
    now,
  );
  void d;
  void e;
  return true;
}

/**
 * Every tick spends at most NOTIFY_CALLS subrequests (ADR 0014). Fan-out gets what's left each
 * minute; every fifth minute the housekeeping steps go first, rotating who is first, so a long
 * fan-out never starves the digest, the weekly summary, retention or the outbox fallback.
 */
export const notificationsJob: Job = {
  name: "notifications",
  async run(env, _ctx, scheduledTime, cronBudget) {
    if (env.FEATURE_NOTIFICATIONS !== "on") return;
    const now = Math.floor(scheduledTime / 1000);
    const minute = Math.floor(scheduledTime / 60_000);
    const total = new Budget(Math.min(NOTIFY_CALLS, cronBudget?.d1.remaining ?? NOTIFY_CALLS));
    const outbox = async () => {
      await pushOutboxJob(env, now, total.share(CRON_OUTBOX_CALLS), cronBudget);
      return false;
    };
    const housekeeping: [string, () => Promise<boolean>][] = [
      ["outbox", outbox],
      ["digest", () => digestStep(env, now, total.share(DIGEST_CALLS))],
      ["weekly", () => weeklyStep(env, now, total.share(8))],
      ["retention", () => retentionStep(env, now, total.share(3))],
    ];
    const turn = Math.floor(minute / 5) % housekeeping.length;
    const steps: [string, () => Promise<boolean>][] =
      minute % 5 === 0
        ? [
            ...housekeeping.slice(turn),
            ...housekeeping.slice(0, turn),
            ["fanout", () => fanoutStep(env, now, total)],
          ]
        : [
            ...(minute % 2 === 0 ? [housekeeping[0] as [string, () => Promise<boolean>]] : []),
            ["fanout", () => fanoutStep(env, now, total)],
          ];
    for (const [name, step] of steps) {
      try {
        await step();
      } catch (err) {
        log("error", "notifications.step_failed", { step: name, err: String(err) });
      }
    }
  },
};
