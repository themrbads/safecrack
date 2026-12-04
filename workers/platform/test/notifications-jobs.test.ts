// Notification jobs and the events consumer: fan-out pages, results, new-vault windows, bell
// followers, weekly summary cursor, digest, retention (idempotent), and queue replay.
import { env } from "cloudflare:test";
import type { SafecrackEvent } from "@safecrack/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notificationsConsumer } from "../src/notifications/events";
import {
  digestStep,
  fanoutStep,
  retentionStep,
  weekStartDay,
  weeklyStep,
} from "../src/notifications/jobs";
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
    expect(await weeklyStep(env, monday + 8 * 3600)).toBe(true);
    expect(await count("notifications WHERE kind = 'weekly_summary'")).toBe(8);
    const job = await env.DB.prepare(
      "SELECT cursor, status FROM notification_jobs WHERE name = 'weekly_summary'",
    ).first<{ cursor: string; status: string }>();
    expect(job).toEqual({ cursor: wallets[7], status: "running" });
    await weeklyStep(env, monday + 8 * 3600 + 60);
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
