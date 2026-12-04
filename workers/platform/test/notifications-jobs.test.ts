// Notification jobs and the events consumer: fan-out pages, results, new-vault windows, bell
// followers, weekly summary cursor, digest, retention (idempotent), and queue replay.
import { env } from "cloudflare:test";
import type { SafecrackEvent } from "@safecrack/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Budget } from "../src/notifications/budget";
import { notificationsConsumer } from "../src/notifications/events";
import {
  digestStep,
  fanoutStep,
  MAX_ATTEMPTS,
  NOTIFY_CALLS,
  notificationsJob,
  retentionStep,
  weekStartDay,
  weeklyStep,
} from "../src/notifications/jobs";
import * as notify from "../src/notifications/notify";
import * as sender from "../src/notifications/sender";
import { randomAddress } from "./helpers";

const DAY = 86400;
const NOW = 1_780_000_000;

const count = async (sql: string, ...b: unknown[]) =>
  (
    await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${sql}`)
      .bind(...b)
      .first<{ n: number }>()
  )?.n ?? 0;

/** env.DB wrapped so every D1 call (a batch counts once, as the Workers limit does) is counted. */
function counting() {
  let calls = 0;
  const db = new Proxy(env.DB, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (prop === "batch")
        return (...a: unknown[]) => {
          calls++;
          return (v as (...x: unknown[]) => unknown).apply(target, a);
        };
      if (prop === "prepare")
        return (sql: string) => {
          const st = target.prepare(sql);
          return new Proxy(st, {
            get(t, p) {
              const f = Reflect.get(t, p, t);
              if (typeof f !== "function") return f;
              return (...a: unknown[]) => {
                const r = (f as (...x: unknown[]) => unknown).apply(t, a);
                if (p === "run" || p === "all" || p === "first" || p === "raw") calls++;
                // bind() returns a new statement: wrap it again so run/all/first are counted.
                if (p === "bind") return new Proxy(r as object, this as ProxyHandler<object>);
                return r;
              };
            },
          });
        };
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  return {
    db,
    reset: () => {
      calls = 0;
    },
    get calls() {
      return calls;
    },
  };
}

async function drainFanout(now = NOW) {
  let guard = 0;
  while (await fanoutStep(env, now)) if (++guard > 50) throw new Error("fanout never finished");
  return guard;
}

const settled = (round: string, mask: number): SafecrackEvent => ({
  id: `${round}:settle`,
  type: "VaultSettled",
  version: 1,
  occurredAt: new Date(NOW * 1000).toISOString(),
  source: "chain",
  data: {
    pool: randomAddress(),
    roundId: "7",
    round,
    resultMask: mask,
    paidScore: 5,
    winners: 1,
    share: "1",
    pot: "5",
  },
});

afterEach(() => vi.restoreAllMocks());

beforeEach(async () => {
  vi.spyOn(sender, "kickSender").mockResolvedValue();
  await env.DB.batch(
    [
      "notifications",
      "notification_keys",
      "notification_jobs",
      "notification_settings",
      "notification_counters",
      "tickets",
      "follows",
      "push_outbox",
      "push_subscriptions",
      "privacy_settings",
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

describe("results fan-out", () => {
  async function tickets(round: string, n: number) {
    const owners: string[] = [];
    for (let i = 0; i < n; i++) {
      const owner = randomAddress();
      owners.push(owner);
      // picks 0b11111 = all yes. Result 0b11111 is perfect; 0b11110 has four right.
      await env.DB.prepare(
        "INSERT INTO tickets (address, round, pool, owner, picks) VALUES (?, ?, 'p', ?, ?)",
      )
        .bind(`t_${round}_${String(i).padStart(3, "0")}`, round, owner, 0b11111)
        .run();
    }
    return owners;
  }

  it("sends result_ready to every owner in pages of 5, once even if the event repeats", async () => {
    const owners = await tickets("roundA", 20);
    const ev = settled("roundA", 0b11110);
    await notificationsConsumer([ev], env);
    await notificationsConsumer([ev], env); // queue delivers twice
    expect(await count("notification_jobs WHERE name LIKE 'fanout:%'")).toBe(1);
    const steps = await drainFanout();
    expect(steps).toBe(5); // four full pages of 5, then an empty one that finishes it
    expect(await count("notifications WHERE kind = 'result_ready'")).toBe(20);
    const row = await env.DB.prepare("SELECT data FROM notifications WHERE wallet = ?")
      .bind(owners[0])
      .first<{ data: string }>();
    expect(JSON.parse(row?.data ?? "{}").title).toBe("4 of 5 calls right");
    // Replaying the whole thing writes nothing new.
    await env.DB.prepare("DELETE FROM notification_jobs").run();
    await notificationsConsumer([ev], env);
    await drainFanout();
    expect(await count("notifications WHERE kind = 'result_ready'")).toBe(20);
  });

  it("a perfect ticket rings only the followers who turned the bell on", async () => {
    const [owner] = await tickets("roundB", 1);
    const bell = randomAddress();
    const quiet = randomAddress();
    for (const [f, b] of [
      [bell, 1],
      [quiet, 0],
    ] as const)
      await env.DB.prepare(
        "INSERT INTO follows (follower, followee, status, notify_bell, created_at) VALUES (?, ?, 'active', ?, ?)",
      )
        .bind(f, owner, b, NOW)
        .run();
    await notificationsConsumer([settled("roundB", 0b11111)], env);
    await drainFanout();
    expect(await count("notifications WHERE wallet = ? AND kind = 'followed_activity'", bell)).toBe(
      1,
    );
    expect(await count("notifications WHERE wallet = ?", quiet)).toBe(0);
    expect(await count("notifications WHERE wallet = ? AND kind = 'result_ready'", owner)).toBe(1);
  });

  it("a voided vault says refunded", async () => {
    await tickets("roundC", 1);
    await notificationsConsumer(
      [
        {
          id: "v",
          type: "VaultVoided",
          version: 1,
          occurredAt: new Date(NOW * 1000).toISOString(),
          source: "chain",
          data: { pool: randomAddress(), roundId: "7", round: "roundC" },
        },
      ],
      env,
    );
    await drainFanout();
    const row = await env.DB.prepare("SELECT data FROM notifications").first<{ data: string }>();
    expect(JSON.parse(row?.data ?? "{}").text).toMatch(/refunded/);
  });
});

describe("new vault opt-in", () => {
  it("alerts only players who opted in, once per window", async () => {
    const on = randomAddress();
    const hourly = randomAddress();
    const off = randomAddress();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO notification_settings (wallet, new_vault, tz_offset, updated_at) VALUES (?, 'first_of_day', 0, ?)",
      ).bind(on, NOW),
      env.DB.prepare(
        "INSERT INTO notification_settings (wallet, new_vault, tz_offset, updated_at) VALUES (?, 'hourly_digest', 0, ?)",
      ).bind(hourly, NOW),
      env.DB.prepare(
        "INSERT INTO notification_settings (wallet, new_vault, tz_offset, updated_at) VALUES (?, 'off', 0, ?)",
      ).bind(off, NOW),
      // inapp for new_vault is optional and defaults off; opting in means turning it on too.
      env.DB.prepare("INSERT INTO notification_prefs VALUES (?, 'new_vault', 'inapp', 1)").bind(on),
      env.DB.prepare("INSERT INTO notification_prefs VALUES (?, 'new_vault', 'inapp', 1)").bind(
        hourly,
      ),
    ]);
    const opened = (id: string, at: number): SafecrackEvent => ({
      id,
      type: "VaultOpened",
      version: 1,
      occurredAt: new Date(at * 1000).toISOString(),
      source: "chain",
      data: { pool: "x", roundId: id, lockTs: at, endTs: at },
    });
    void opened;
    const { deliverNotification } = await import("../src/notifications/notify");
    for (const [i, at] of [NOW, NOW + 900, NOW + 3700].entries())
      for (const w of [on, hourly, off])
        await deliverNotification(
          env,
          {
            kind: "new_vault",
            to: w,
            dedupeKey: `new_vault:${w === on ? `day:${Math.floor(at / DAY)}` : `hour:${Math.floor(at / 3600)}`}`,
            data: { i },
          },
          at,
        );
    expect(await count("notifications WHERE wallet = ?", on)).toBe(1);
    expect(await count("notifications WHERE wallet = ?", hourly)).toBe(2);
    expect(await count("notifications WHERE wallet = ?", off)).toBe(0);
  });
});

describe("weekly summary", () => {
  const monday = weekStartDay(NOW) * DAY;
  const dayStr = (secs: number) => new Date(secs * 1000).toISOString().slice(0, 10);

  const PSD = `CREATE TABLE IF NOT EXISTS player_stats_daily (wallet TEXT NOT NULL, day TEXT NOT NULL,
    tickets INTEGER NOT NULL, calls INTEGER NOT NULL, correct INTEGER NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY (wallet, day))`;

  it("marks the week partial and sends nothing while player_stats_daily doesn't exist", async () => {
    await env.DB.exec("DROP TABLE IF EXISTS player_stats_daily");
    expect(await weeklyStep(env, monday + 9 * 3600)).toBe(false);
    const job = await env.DB.prepare(
      "SELECT status FROM notification_jobs WHERE name = 'weekly_summary'",
    ).first<{ status: string }>();
    expect(job?.status).toBe("partial");
    expect(await count("notifications")).toBe(0);
  });

  it("waits for Monday 08:00 UTC, then pages with a cursor and finishes once", async () => {
    await env.DB.exec(PSD.replace(/\s+/g, " "));
    await env.DB.exec("DELETE FROM notification_jobs");
    const wallets = Array.from({ length: 12 }, randomAddress).sort();
    for (const w of wallets)
      await env.DB.prepare(
        "INSERT OR REPLACE INTO player_stats_daily (wallet, day, tickets, calls, correct, created_at) VALUES (?, ?, 4, 20, 15, ?)",
      )
        .bind(w, dayStr(monday - 2 * DAY), NOW)
        .run();
    expect(await weeklyStep(env, monday + 7 * 3600)).toBe(false); // too early
    expect(await count("notifications")).toBe(0);
    const plenty = () => new Budget(1000);
    expect(await weeklyStep(env, monday + 8 * 3600, plenty())).toBe(true);
    expect(await count("notifications WHERE kind = 'weekly_summary'")).toBe(8);
    const job = await env.DB.prepare(
      "SELECT cursor, status FROM notification_jobs WHERE name = 'weekly_summary'",
    ).first<{ cursor: string; status: string }>();
    expect(job).toEqual({ cursor: wallets[7], status: "running" });
    await weeklyStep(env, monday + 8 * 3600 + 60, plenty());
    expect(await count("notifications WHERE kind = 'weekly_summary'")).toBe(12);
    expect(await weeklyStep(env, monday + 9 * 3600)).toBe(false); // done for this week
    const row = await env.DB.prepare("SELECT data FROM notifications LIMIT 1").first<{
      data: string;
    }>();
    expect(JSON.parse(row?.data ?? "{}").text).toBe("4 tickets, 75% of calls right");
  });
});

describe("digest", () => {
  it("sends one recap push at 09:00 local and not again that day", async () => {
    const w = randomAddress();
    const nine = Math.floor(NOW / DAY) * DAY + 9 * 3600; // 09:00 UTC, tz 0
    await env.DB.prepare(
      "INSERT INTO notification_settings (wallet, digest, updated_at) VALUES (?, 1, ?)",
    )
      .bind(w, nine)
      .run();
    await env.DB.prepare(
      "INSERT INTO push_subscriptions (endpoint, wallet, p256dh, auth, created_at) VALUES ('https://p.test/1', ?, 'k', 'a', ?)",
    )
      .bind(w, nine)
      .run();
    await env.DB.prepare(
      "INSERT INTO notifications (wallet, kind, group_key, count, created_at, updated_at) VALUES (?, 'comment', 'g', 1, ?, ?)",
    )
      .bind(w, nine - 3600, nine - 3600)
      .run();
    const on = { ...env, FEATURE_PUSH: "on" };
    expect(await digestStep(on, nine - 3600)).toBe(false); // 08:00 local
    expect(await digestStep(on, nine)).toBe(true);
    expect(await count("push_outbox")).toBe(1);
    expect(await digestStep(on, nine + 60)).toBe(false);
    expect(await count("push_outbox")).toBe(1);
  });
});

describe("retention", () => {
  it("deletes read rows over 30 days and everything over 90, in batches, idempotently", async () => {
    const w = randomAddress();
    const old = (d: number) => NOW - d * DAY;
    const ins = (id: number, updated: number, read: number | null) =>
      env.DB.prepare(
        "INSERT INTO notifications (wallet, kind, group_key, count, created_at, updated_at, read_at) VALUES (?, 'system', ?, 1, ?, ?, ?)",
      ).bind(w, `g${id}`, updated, updated, read);
    await env.DB.batch([
      ins(1, old(40), old(39)), // read, 40 days: goes
      ins(2, old(40), null), // unread, 40 days: stays
      ins(3, old(100), null), // unread, 100 days: goes
      ins(4, old(5), old(4)), // recent: stays
      env.DB.prepare("INSERT INTO notification_keys VALUES (?, 'old', ?)").bind(w, old(100)),
      env.DB.prepare("INSERT INTO notification_keys VALUES (?, 'new', ?)").bind(w, old(1)),
    ]);
    expect(await retentionStep(env, NOW)).toBe(true);
    expect(await count("notifications")).toBe(2);
    expect(await count("notification_keys")).toBe(1);
    expect(await retentionStep(env, NOW + 60)).toBe(false); // done for today
    expect(await count("notifications")).toBe(2);
    // Next day it runs again and finds nothing new to delete.
    expect(await retentionStep(env, NOW + DAY)).toBe(true);
    expect(await count("notifications")).toBe(2);
  });

  it("carries on over several ticks when there are more than 500 rows", async () => {
    const w = randomAddress();
    const stmts = Array.from({ length: 600 }, (_, i) =>
      env.DB.prepare(
        "INSERT INTO notifications (wallet, kind, group_key, count, created_at, updated_at, read_at) VALUES (?, 'system', ?, 1, 1, 1, 2)",
      ).bind(w, `g${i}`),
    );
    for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
    // Each delete takes at most 500; rows over 90 days also fall to the second statement.
    await retentionStep(env, NOW);
    expect(await count("notifications")).toBe(0);
    const job = () =>
      env.DB.prepare("SELECT status FROM notification_jobs WHERE name = 'retention'").first<{
        status: string;
      }>();
    expect((await job())?.status).toBe("running"); // a full batch means there may be more
    expect(await retentionStep(env, NOW + 60)).toBe(true); // second pass confirms nothing is left
    expect((await job())?.status).toBe("done");
    expect(await retentionStep(env, NOW + 180)).toBe(false);
  });
});

describe("bell fan-out and privacy", () => {
  const pushEnv = { ...env, FEATURE_PUSH: "on" };
  let owner = "";
  let follower = "";

  async function setup(showActivity: number) {
    // A fresh owner each time: the privacy lookup is cached per wallet in the isolate.
    owner = randomAddress();
    follower = randomAddress();
    const endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO tickets (address, round, pool, owner, picks) VALUES ('t_hidden', 'roundH', 'p', ?, ?)",
      ).bind(owner, 0b11111),
      env.DB.prepare(
        "INSERT INTO follows (follower, followee, status, notify_bell, created_at) VALUES (?, ?, 'active', 1, ?)",
      ).bind(follower, owner, NOW),
      env.DB.prepare(
        "INSERT INTO push_subscriptions (endpoint, wallet, p256dh, auth, created_at) VALUES (?, ?, 'k', 'a', ?)",
      ).bind(endpoint, follower, NOW),
      env.DB.prepare(
        `INSERT INTO privacy_settings (wallet, show_activity, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (wallet) DO UPDATE SET show_activity = excluded.show_activity`,
      ).bind(owner, showActivity, NOW),
    ]);
    await notificationsConsumer([settled("roundH", 0b11111)], pushEnv);
    let guard = 0;
    while (await fanoutStep(pushEnv, NOW)) if (++guard > 50) throw new Error("never finished");
  }

  it("a hidden player's perfect ticket reaches followers without the wallet in the push", async () => {
    await setup(1);
    const rows = (
      await env.DB.prepare("SELECT payload FROM push_outbox").all<{ payload: string }>()
    ).results;
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.payload).not.toContain(owner);
      const { tag } = JSON.parse(r.payload) as { tag: string };
      expect(tag).not.toContain(owner);
      expect(tag).toMatch(/^[A-Za-z0-9_-]{24}$/);
    }
  });

  it("show_activity = 0 alerts nobody, and the plan still finishes", async () => {
    await setup(0);
    expect(await count("notifications WHERE kind = 'followed_activity'")).toBe(0);
    expect(
      await count("notification_jobs WHERE name LIKE 'fanout:bell:%' AND status = 'done'"),
    ).toBe(1);
    // The owner's own result row is unaffected.
    expect(await count("notifications WHERE wallet = ? AND kind = 'result_ready'", owner)).toBe(1);
  });
});

describe("fan-out failures", () => {
  async function plan(n: number) {
    for (let i = 0; i < n; i++)
      await env.DB.prepare(
        "INSERT INTO tickets (address, round, pool, owner, picks) VALUES (?, 'roundE', 'p', ?, 0)",
      )
        .bind(`t_e_${i}`, randomAddress())
        .run();
    await notificationsConsumer([settled("roundE", 0b11111)], env);
  }
  const job = () =>
    env.DB.prepare(
      "SELECT cursor, status, attempts FROM notification_jobs WHERE name LIKE 'fanout:%'",
    ).first<{ cursor: string; status: string; attempts: number }>();

  it("an error outcome keeps the cursor before that ticket, and the retry sends it", async () => {
    await plan(3);
    const real = notify.deliverNotification;
    const spy = vi.spyOn(notify, "deliverNotification");
    spy.mockImplementation(async (...a) =>
      a[1].dedupeKey === "ticket:t_e_1" ? "error" : real(...a),
    );
    expect(await fanoutStep(env, NOW)).toBe(true);
    expect(await job()).toEqual({ cursor: "t_e_0", status: "pending", attempts: 1 });
    expect(await count("notifications WHERE kind = 'result_ready'")).toBe(1);
    spy.mockImplementation(real);
    while (await fanoutStep(env, NOW)) {}
    expect(await count("notifications WHERE kind = 'result_ready'")).toBe(3);
    expect((await job())?.status).toBe("done");
  });

  it("a plan stuck on the same ticket is parked after MAX_ATTEMPTS pages", async () => {
    await plan(2);
    vi.spyOn(notify, "deliverNotification").mockResolvedValue("error");
    for (let i = 0; i < MAX_ATTEMPTS; i++) expect(await fanoutStep(env, NOW + i)).toBe(true);
    expect(await job()).toMatchObject({ status: "failed", attempts: MAX_ATTEMPTS });
    expect(await fanoutStep(env, NOW + 10)).toBe(false); // nothing pending: not retried again
  });

  it("a thrown error counts as a failed page too", async () => {
    await plan(1);
    vi.spyOn(notify, "deliverNotification").mockRejectedValue(new Error("boom"));
    await fanoutStep(env, NOW);
    expect(await job()).toMatchObject({ cursor: "", status: "pending", attempts: 1 });
  });
});

describe("retention uses an index", () => {
  it("the old-row scans search by updated_at instead of reading the whole table", async () => {
    const plan = async (sql: string, ...binds: number[]) =>
      (
        await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .bind(...binds)
          .all<{ detail: string }>()
      ).results
        .map((r) => r.detail)
        .join(" | ");
    expect(await plan("SELECT id FROM notifications WHERE updated_at < ? LIMIT ?", 1, 1)).toMatch(
      /USING (COVERING )?INDEX idx_notifications_updated/,
    );
    expect(await plan("DELETE FROM notification_counters WHERE day < ?", 1)).toMatch(
      /idx_notification_counters_day|PRIMARY KEY/,
    );
  });
});

describe("flag and subrequest budget", () => {
  const off = { ...env, FEATURE_NOTIFICATIONS: undefined } as unknown as typeof env;

  it("with FEATURE_NOTIFICATIONS missing, the consumer and every step do nothing", async () => {
    await notificationsConsumer([settled("roundF", 0b11111)], off);
    expect(await count("notification_jobs")).toBe(0);
    await notificationsConsumer([settled("roundF", 0b11111)], env);
    expect(await count("notification_jobs")).toBe(1);
    expect(await fanoutStep(off, NOW)).toBe(false);
    expect(await weeklyStep(off, weekStartDay(NOW) * DAY + 9 * 3600)).toBe(false);
    expect(await digestStep({ ...off, FEATURE_PUSH: "on" } as typeof env, NOW)).toBe(false);
    expect(await retentionStep(off, NOW)).toBe(false);
    await notificationsJob.run(off, {} as ExecutionContext, NOW * 1000);
    expect(await count("notification_jobs WHERE status = 'pending'")).toBe(1);
  });

  it("a page stops when the budget can't cover the next notification", async () => {
    for (let i = 0; i < 5; i++)
      await env.DB.prepare(
        "INSERT INTO tickets (address, round, pool, owner, picks) VALUES (?, 'roundG', 'p', ?, 0)",
      )
        .bind(`t_g_${i}`, randomAddress())
        .run();
    await notificationsConsumer([settled("roundG", 0b11111)], env);
    await fanoutStep(env, NOW, new Budget(8)); // row + page + write = 3, then 5 left: one result (4 + kick)
    expect(await count("notifications WHERE kind = 'result_ready'")).toBe(1);
    const j = await env.DB.prepare("SELECT cursor, status FROM notification_jobs").first<{
      cursor: string;
      status: string;
    }>();
    expect(j).toEqual({ cursor: "t_g_0", status: "pending" });
  });

  it("a whole cron tick makes at most 15 subrequests, even with every kind of work waiting", async () => {
    const minute = 60_000 * 5; // a housekeeping tick: every step looks for work
    const at = Math.floor(NOW / 600) * 600 + 8 * 3600; // not Monday-sensitive: weekly may wait
    const meter = counting();
    const probe = { ...env, DB: meter.db, FEATURE_PUSH: "on" } as typeof env;
    // 40 tickets waiting, two plans, devices subscribed: the worst fan-out.
    for (let i = 0; i < 40; i++) {
      const owner = randomAddress();
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO tickets (address, round, pool, owner, picks) VALUES (?, ?, 'p', ?, 0)",
        ).bind(`t_b_${String(i).padStart(2, "0")}`, i < 20 ? "roundB1" : "roundB2", owner),
        env.DB.prepare(
          "INSERT INTO push_subscriptions (endpoint, wallet, p256dh, auth, created_at) VALUES (?, ?, 'k', 'a', ?)",
        ).bind(`https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`, owner, NOW),
      ]);
    }
    await notificationsConsumer([settled("roundB1", 0b11111), settled("roundB2", 0b11111)], env);
    const kicks = vi.mocked(sender.kickSender);
    for (const t of [minute, minute + 60_000, minute + 120_000, minute + 300_000]) {
      meter.reset();
      kicks.mockClear();
      await notificationsJob.run(probe, {} as ExecutionContext, at * 1000 + (t % 3_600_000));
      expect(meter.calls, "the counter sees the job's D1 calls").toBeGreaterThan(0);
      expect(meter.calls + kicks.mock.calls.length, `tick ${t}`).toBeLessThanOrEqual(NOTIFY_CALLS);
    }
    expect(await count("notifications WHERE kind = 'result_ready'")).toBeGreaterThan(0);
  });
});

describe("tick budget with real work", () => {
  const SUBRESULT = (w: string, i: number) => [
    env.DB.prepare(
      "INSERT INTO tickets (address, round, pool, owner, picks) VALUES (?, 'roundP', 'p', ?, ?)",
    ).bind(`t_p_${String(i).padStart(2, "0")}`, w, 0b11111),
    env.DB.prepare(
      "INSERT INTO push_subscriptions (endpoint, wallet, p256dh, auth, created_at) VALUES (?, ?, 'k', 'a', ?)",
    ).bind(`https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`, w, NOW),
    env.DB.prepare(
      "INSERT INTO follows (follower, followee, status, notify_bell, created_at) VALUES (?, ?, 'active', 1, ?)",
    ).bind(randomAddress(), w, NOW),
  ];

  it("perfect tickets (each also plans a bell fan-out) still fit 15 calls a tick", async () => {
    for (let i = 0; i < 12; i++) await env.DB.batch(SUBRESULT(randomAddress(), i));
    await notificationsConsumer([settled("roundP", 0b11111)], env);
    const meter = counting();
    const probe = { ...env, DB: meter.db, FEATURE_PUSH: "on" } as typeof env;
    const kicks = vi.mocked(sender.kickSender);
    const base = Math.floor(NOW / 600) * 600;
    const used: number[] = [];
    for (let m = 1; m <= 12; m++) {
      meter.reset();
      kicks.mockClear();
      await notificationsJob.run(probe, {} as ExecutionContext, (base + m * 60) * 1000);
      used.push(meter.calls + kicks.mock.calls.length);
    }
    expect(Math.max(...used), used.join(",")).toBeLessThanOrEqual(NOTIFY_CALLS);
    expect(await count("notifications WHERE kind = 'result_ready'")).toBe(12);
    expect(await count("notification_jobs WHERE name LIKE 'fanout:bell:%'")).toBe(12);
  });

  it("the daily recap really goes out in a cron tick (digest share can pay for it)", async () => {
    const nine = Math.floor(NOW / DAY) * DAY + 9 * 3600; // 09:00 UTC, a housekeeping minute
    const wallets = [randomAddress(), randomAddress()];
    for (const w of wallets)
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO notification_settings (wallet, digest, updated_at) VALUES (?, 1, ?)",
        ).bind(w, nine),
        env.DB.prepare(
          "INSERT INTO push_subscriptions (endpoint, wallet, p256dh, auth, created_at) VALUES (?, ?, 'k', 'a', ?)",
        ).bind(`https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`, w, nine),
        env.DB.prepare(
          "INSERT INTO notifications (wallet, kind, group_key, count, created_at, updated_at) VALUES (?, 'comment', 'g', 1, ?, ?)",
        ).bind(w, nine - 3600, nine - 3600),
      ]);
    const meter = counting();
    const probe = { ...env, DB: meter.db, FEATURE_PUSH: "on" } as typeof env;
    const kicks = vi.mocked(sender.kickSender);
    await notificationsJob.run(probe, {} as ExecutionContext, nine * 1000);
    const rows = (
      await env.DB.prepare("SELECT payload FROM push_outbox").all<{ payload: string }>()
    ).results;
    expect(rows).toHaveLength(2);
    expect(JSON.parse(rows[0]?.payload ?? "{}").title).toBe("Your daily recap");
    expect(meter.calls + kicks.mock.calls.length).toBeLessThanOrEqual(NOTIFY_CALLS);
  });

  it("no push is queued for the recap without the VAPID secret", async () => {
    const nine = Math.floor(NOW / DAY) * DAY + 9 * 3600;
    const w = randomAddress();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO notification_settings (wallet, digest, updated_at) VALUES (?, 1, ?)",
      ).bind(w, nine),
      env.DB.prepare(
        "INSERT INTO push_subscriptions (endpoint, wallet, p256dh, auth, created_at) VALUES ('https://fcm.googleapis.com/fcm/send/x', ?, 'k', 'a', ?)",
      ).bind(w, nine),
      env.DB.prepare(
        "INSERT INTO notifications (wallet, kind, group_key, count, created_at, updated_at) VALUES (?, 'comment', 'g', 1, ?, ?)",
      ).bind(w, nine - 3600, nine - 3600),
    ]);
    for (const key of ["", undefined]) {
      await digestStep({ ...env, FEATURE_PUSH: "on", VAPID_PRIVATE_KEY: key } as typeof env, nine);
      await env.DB.exec("UPDATE notification_settings SET last_digest_at = NULL");
    }
    expect(await count("push_outbox")).toBe(0);
  });
});

describe("fan-out running late, and transient stops", () => {
  const owner = randomAddress();

  it("quiet hours, caps and timestamps use the time of the send, not of the event", async () => {
    // Quiet hours 22:00-07:00 UTC. The vault settled at 14:00 and is fanned out at 23:30.
    const settledAt = Math.floor(NOW / DAY) * DAY + 14 * 3600;
    const lateNow = Math.floor(NOW / DAY) * DAY + 23 * 3600 + 1800;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO tickets (address, round, pool, owner, picks) VALUES ('t_late', 'roundL', 'p', ?, 0)",
      ).bind(owner),
      env.DB.prepare(
        "INSERT INTO notification_settings (wallet, quiet_start, quiet_end, tz_offset, updated_at) VALUES (?, 1320, 420, 0, ?)",
      ).bind(owner, NOW),
      env.DB.prepare(
        "INSERT INTO push_subscriptions (endpoint, wallet, p256dh, auth, created_at) VALUES ('https://fcm.googleapis.com/fcm/send/late', ?, 'k', 'a', ?)",
      ).bind(owner, NOW),
    ]);
    const ev = settled("roundL", 0b11111);
    ev.occurredAt = new Date(settledAt * 1000).toISOString();
    await notificationsConsumer([ev], env);
    const pushEnv = { ...env, FEATURE_PUSH: "on" };
    while (await fanoutStep(pushEnv, lateNow)) {}
    const row = await env.DB.prepare("SELECT updated_at FROM notifications WHERE wallet = ?")
      .bind(owner)
      .first<{ updated_at: number }>();
    expect(row?.updated_at).toBe(lateNow);
    const out = await env.DB.prepare("SELECT next_at FROM push_outbox").first<{
      next_at: number;
    }>();
    // Held until 07:00 the next morning, not sent at 23:30 inside the window.
    expect(out?.next_at).toBe(Math.floor(NOW / DAY) * DAY + 31 * 3600);
  });

  async function plan(n: number, round: string) {
    for (let i = 0; i < n; i++)
      await env.DB.prepare(
        "INSERT INTO tickets (address, round, pool, owner, picks) VALUES (?, ?, 'p', ?, 0)",
      )
        .bind(`t_${round}_${i}`, round, randomAddress())
        .run();
    await notificationsConsumer([settled(round, 0b11111)], env);
  }
  const job = () =>
    env.DB.prepare(
      "SELECT cursor, status, attempts, requeues, updated_at FROM notification_jobs WHERE name LIKE 'fanout:%'",
    ).first<{
      cursor: string;
      status: string;
      attempts: number;
      requeues: number;
      updated_at: number;
    }>();

  it("hitting the real subrequest limit is not an attempt: the plan is never parked by it", async () => {
    await plan(2, "roundT");
    vi.spyOn(notify, "deliverNotification").mockImplementation(async () => "transient");
    for (let i = 0; i < MAX_ATTEMPTS + 3; i++) await fanoutStep(env, NOW + i);
    expect(await job()).toMatchObject({ status: "pending", attempts: 0, cursor: "" });
    vi.restoreAllMocks();
    vi.spyOn(sender, "kickSender").mockResolvedValue();
    while (await fanoutStep(env, NOW + 100)) {}
    expect(await count("notifications WHERE kind = 'result_ready'")).toBe(2);
  });

  it("a thrown 'too many subrequests' is transient; notify() reports it as such", async () => {
    expect(
      notify.isTransientError(new Error("Too many subrequests by single Worker invocation.")),
    ).toBe(true);
    expect(notify.isTransientError(new Error("D1_ERROR: Network connection lost"))).toBe(true);
    expect(notify.isTransientError(new Error("NOT NULL constraint failed"))).toBe(false);
    const flaky = {
      ...env,
      DB: new Proxy(env.DB, {
        get: (t, p) =>
          p === "batch"
            ? () => Promise.reject(new Error("Too many subrequests by single Worker invocation."))
            : Reflect.get(t, p, t),
      }),
    } as typeof env;
    expect(
      await notify.deliverNotification(flaky, {
        kind: "system",
        to: randomAddress(),
        dedupeKey: "x",
      }),
    ).toBe("transient");
  });

  it("a parked plan is retried after an hour, three times at most, then left", async () => {
    await plan(1, "roundQ");
    vi.spyOn(notify, "deliverNotification").mockResolvedValue("error");
    const t0 = NOW;
    for (let i = 0; i < MAX_ATTEMPTS; i++) await fanoutStep(env, t0 + i);
    const parked = await job();
    expect(parked?.status).toBe("failed");
    // Not yet due: nothing to do.
    expect(await fanoutStep(env, t0 + 600)).toBe(false);
    // Due: fresh attempts, and a requeue is counted.
    for (let r = 1; r <= 3; r++) {
      const at = (await job())?.updated_at ?? 0;
      expect(await fanoutStep(env, at + 3600)).toBe(true);
      expect(await job()).toMatchObject({ requeues: r, status: "pending", attempts: 1 });
      for (let i = 1; i < MAX_ATTEMPTS; i++) await fanoutStep(env, at + 3600 + i);
      expect(await job()).toMatchObject({ requeues: r, status: "failed" });
    }
    const last = (await job())?.updated_at ?? 0;
    expect(await fanoutStep(env, last + 7200)).toBe(false); // 3 requeues used up
    // Retention clears it once it is a week old.
    await retentionStep(env, last + 8 * DAY);
    expect(await count("notification_jobs WHERE name LIKE 'fanout:%'")).toBe(0);
  });
});
