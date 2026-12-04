// The notifications cron job: one entry in src/jobs.ts that runs these steps in order. Each tick
// stays inside the free budget (10 ms CPU, 50 subrequests): fan-out sends a page of 8, the others
// touch a few rows, and every step starts with one cheap "is there work?" read.
//   1. fanout    pending event fan-outs (new vault, results, bell followers)
//   2. outbox    cron fallback for pushes the PushSender alarm missed
//   3. digest    one recap push a day for players in digest mode
//   4. weekly    Monday 08:00 UTC: one weekly_summary per player who played last week
//   5. retention daily: delete read rows over 30 days and all rows over 90 days, 500 at a time
import type { NotificationSettings } from "@safecrack/shared";
import type { Job } from "../jobs";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { type FanoutPlan, runFanout } from "./events";
import { deliverNotification, settingsFromRow } from "./notify";
import { enqueuePush, unixDay } from "./push";
import { pushOutboxJob } from "./sender";

const DAY = 86400;
export const READ_KEEP_DAYS = 30;
export const ALL_KEEP_DAYS = 90;
export const RETENTION_BATCH = 500;
export const WEEKLY_PAGE = 8;
export const DIGEST_PAGE = 8;
/** Local hour (24 h clock) the daily recap goes out. */
export const DIGEST_HOUR = 9;

interface JobRow {
  cursor: string | null;
  period: string | null;
  status: string | null;
}
const getJob = (env: Env, name: string) =>
  env.DB.prepare("SELECT cursor, period, status FROM notification_jobs WHERE name = ?")
    .bind(name)
    .first<JobRow>();
const putJob = (env: Env, name: string, j: JobRow, now: number) =>
  env.DB.prepare(
    `INSERT INTO notification_jobs (name, cursor, period, status, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET cursor = excluded.cursor, period = excluded.period,
       status = excluded.status, updated_at = excluded.updated_at`,
  )
    .bind(name, j.cursor, j.period, j.status, now)
    .run();

/** Step 1: one page of the oldest pending fan-out. Returns true if it did any work. */
export async function fanoutStep(env: Env, now: number): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT name, cursor, period FROM notification_jobs
     WHERE name LIKE 'fanout:%' AND status = 'pending' ORDER BY updated_at LIMIT 1`,
  ).first<{ name: string; cursor: string; period: string }>();
  if (!row) return false;
  const next = await runFanout(env, JSON.parse(row.period) as FanoutPlan, row.cursor);
  await putJob(
    env,
    row.name,
    { cursor: next ?? row.cursor, period: row.period, status: next === null ? "done" : "pending" },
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
export async function weeklyStep(env: Env, now: number): Promise<boolean> {
  const start = weekStartDay(now);
  if (now < start * DAY + 8 * 3600) return false; // before Monday 08:00 UTC
  const key = dayString(start);
  const job = await getJob(env, "weekly_summary");
  if (job?.period === key && job.status === "done") return false;
  const cursor = job?.period === key ? (job.cursor ?? "") : "";
  const from = dayString(start - 7);
  const to = dayString(start - 1);
  let rows: { wallet: string; tickets: number; calls: number; correct: number }[];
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
    await putJob(env, "weekly_summary", { cursor: "", period: key, status: "partial" }, now);
    return false;
  }
  let streaks = new Map<string, number>();
  if (rows.length) {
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
  for (const r of rows) {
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
    );
  }
  const done = rows.length < WEEKLY_PAGE;
  await putJob(
    env,
    "weekly_summary",
    {
      cursor: rows[rows.length - 1]?.wallet ?? cursor,
      period: key,
      status: done ? "done" : "running",
    },
    now,
  );
  return rows.length > 0;
}

/** Step 3: players in digest mode get one push at 09:00 local with what they missed. */
export async function digestStep(env: Env, now: number): Promise<boolean> {
  if (env.FEATURE_PUSH !== "on") return false;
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
  for (const r of results) {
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
      { settings, channels: new Set(["push"]), pushesToday: 0, now },
    );
  }
  return results.length > 0;
}

/** Step 5: runs once a day; deletes 500 rows per statement and carries on next tick until done. */
export async function retentionStep(env: Env, now: number): Promise<boolean> {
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
        `DELETE FROM notification_jobs WHERE name LIKE 'fanout:%' AND status = 'done' AND updated_at < ?`,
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

export const notificationsJob: Job = {
  name: "notifications",
  async run(env, _ctx, scheduledTime) {
    const now = Math.floor(scheduledTime / 1000);
    const steps: [string, () => Promise<boolean>][] = [
      ["fanout", () => fanoutStep(env, now)],
      [
        "outbox",
        async () => {
          await pushOutboxJob(env, now);
          return false;
        },
      ],
      ["digest", () => digestStep(env, now)],
      ["weekly", () => weeklyStep(env, now)],
      ["retention", () => retentionStep(env, now)],
    ];
    for (const [name, step] of steps) {
      try {
        // Fan-out is the heavy step; when it ran, leave the rest for the next tick.
        if (await step()) if (name === "fanout") return;
      } catch (err) {
        log("error", "notifications.step_failed", { step: name, err: String(err) });
      }
    }
  },
};
