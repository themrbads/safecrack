// notify(): dedupe, grouping, self and blocked drops, preferences, quiet hours, daily caps and
// channel isolation (src/notifications/notify.ts).
import { env } from "cloudflare:test";
import { DAILY_CAP, DEFAULT_SETTINGS, DM_ACTOR_DAILY_CAP } from "@safecrack/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { channels } from "../src/notifications/channels";
import { deliverNotification, notify } from "../src/notifications/notify";
import * as sender from "../src/notifications/sender";
import { clearBlockCache } from "../src/safety/blocks";
import { randomAddress } from "./helpers";

const NOW = 1_780_000_000; // a fixed unix time
const pushEnv = {
  ...env,
  FEATURE_NOTIFICATIONS: "on",
  FEATURE_PUSH: "on",
  VAPID_PUBLIC_KEY: "x",
  VAPID_PRIVATE_KEY: "y",
};

const rows = async (wallet: string) =>
  (
    await env.DB.prepare("SELECT * FROM notifications WHERE wallet = ? ORDER BY id")
      .bind(wallet)
      .all<{ id: number; kind: string; count: number; actor: string; group_key: string }>()
  ).results;
const outbox = async () =>
  (
    await env.DB.prepare("SELECT * FROM push_outbox ORDER BY id").all<{
      next_at: number;
      payload: string;
    }>()
  ).results;

async function subscribe(wallet: string) {
  await env.DB.prepare(
    `INSERT INTO push_subscriptions (endpoint, wallet, p256dh, auth, created_at)
     VALUES (?, ?, 'k', 'a', ?)`,
  )
    .bind(`https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`, wallet, NOW)
    .run();
}

let to: string;
let actor: string;
beforeEach(async () => {
  to = randomAddress();
  actor = randomAddress();
  await env.DB.exec("DELETE FROM push_outbox");
  // Keep the PushSender asleep: these tests look at the queue, not at sending.
  vi.spyOn(sender, "kickSender").mockResolvedValue();
});
afterEach(() => vi.restoreAllMocks());

describe("notify()", () => {
  it("stores one row and treats the same dedupeKey twice as one", async () => {
    const input = { kind: "mention" as const, to, actor, dedupeKey: "mention:1" };
    expect(await deliverNotification(env, input, NOW)).toBe("stored");
    expect(await deliverNotification(env, input, NOW)).toBe("duplicate");
    await notify(env, input);
    expect(await rows(to)).toHaveLength(1);
  });

  it("groups unread rows by ref and counts them; a read row starts a new group", async () => {
    const ref = { type: "post", id: "p1" };
    for (let i = 0; i < 12; i++)
      await deliverNotification(
        env,
        { kind: "reaction_summary", to, actor: randomAddress(), ref, dedupeKey: `react:p1:${i}` },
        NOW + i,
      );
    let list = await rows(to);
    expect(list).toHaveLength(1);
    expect(list[0]?.count).toBe(12);
    await env.DB.prepare("UPDATE notifications SET read_at = ? WHERE wallet = ?")
      .bind(NOW, to)
      .run();
    expect(
      await deliverNotification(
        env,
        { kind: "reaction_summary", to, actor, ref, dedupeKey: "react:p1:new" },
        NOW + 20,
      ),
    ).toBe("stored");
    list = await rows(to);
    expect(list.map((r) => r.count)).toEqual([12, 1]);
  });

  it("drops self-notifications and blocked actors", async () => {
    expect(
      await deliverNotification(env, { kind: "mention", to, actor: to, dedupeKey: "s" }, NOW),
    ).toBe("self");
    // A real block row, from either direction, through moderation's blockedSet().
    clearBlockCache();
    await env.DB.prepare("INSERT INTO blocks (blocker, blocked, created_at) VALUES (?, ?, ?)")
      .bind(actor, to, NOW)
      .run();
    expect(await deliverNotification(env, { kind: "dm", to, actor, dedupeKey: "b" }, NOW)).toBe(
      "blocked",
    );
    expect(await rows(to)).toHaveLength(0);
  });

  it("drops actors and communities the player muted", async () => {
    await env.DB.prepare(
      `INSERT INTO notification_subjects VALUES (?, 'community', 'c1', 'mute', ?)`,
    )
      .bind(to, NOW)
      .run();
    const r = await deliverNotification(
      env,
      { kind: "community_post", to, actor, dedupeKey: "cp", data: { communityId: "c1" } },
      NOW,
    );
    expect(r).toBe("muted");
  });

  it("refuses bad input without throwing", async () => {
    expect(await deliverNotification(env, { kind: "nope" as "dm", to, dedupeKey: "x" }, NOW)).toBe(
      "invalid",
    );
    expect(await deliverNotification(env, { kind: "dm", to: "short", dedupeKey: "x" }, NOW)).toBe(
      "invalid",
    );
  });

  it("follows preferences: defaults, overrides, and in-app off", async () => {
    // new_vault is off on every channel by default.
    expect(await deliverNotification(env, { kind: "new_vault", to, dedupeKey: "v1" }, NOW)).toBe(
      "disabled",
    );
    await env.DB.prepare("INSERT INTO notification_prefs VALUES (?, 'new_vault', 'inapp', 1)")
      .bind(to)
      .run();
    expect(await deliverNotification(env, { kind: "new_vault", to, dedupeKey: "v2" }, NOW)).toBe(
      "stored",
    );
    // in-app is optional for result_ready: turned off, the row isn't written.
    await env.DB.prepare("INSERT INTO notification_prefs VALUES (?, 'result_ready', 'inapp', 0)")
      .bind(to)
      .run();
    expect(
      await deliverNotification(env, { kind: "result_ready", to, dedupeKey: "ticket:1" }, NOW),
    ).toBe("pushed_only");
    // mention's in-app row can't be turned off.
    await env.DB.prepare("INSERT INTO notification_prefs VALUES (?, 'mention', 'inapp', 0)")
      .bind(to)
      .run();
    expect(
      await deliverNotification(env, { kind: "mention", to, actor, dedupeKey: "m" }, NOW),
    ).toBe("stored");
  });

  it("caps in-app rows per day and counts what it suppressed", async () => {
    await deliverNotification(env, { kind: "mention", to, actor, dedupeKey: "early" }, NOW);
    const stmts = Array.from({ length: DAILY_CAP.inapp }, (_, i) =>
      env.DB.prepare(
        `INSERT INTO notifications (wallet, kind, group_key, count, created_at, updated_at)
         VALUES (?, 'system', ?, 1, ?, ?)`,
      ).bind(to, `g${i}`, NOW, NOW),
    );
    await env.DB.batch(stmts);
    expect(
      await deliverNotification(env, { kind: "mention", to, actor, dedupeKey: "over" }, NOW),
    ).toBe("capped");
    const c = await env.DB.prepare("SELECT suppressed FROM notification_counters WHERE wallet = ?")
      .bind(to)
      .first<{ suppressed: number }>();
    expect(c?.suppressed).toBe(1);
    // A repeat of an already-delivered key is a duplicate, not another suppression.
    expect(
      await deliverNotification(env, { kind: "mention", to, actor, dedupeKey: "early" }, NOW),
    ).toBe("duplicate");
    // Tomorrow the cap is fresh.
    expect(
      await deliverNotification(
        env,
        { kind: "mention", to, actor, dedupeKey: "next" },
        NOW + 86400,
      ),
    ).toBe("stored");
  });

  it("a throwing channel never fails notify()", async () => {
    const boom = {
      id: "email" as const,
      enabled: () => true,
      deliver: async () => {
        throw new Error("down");
      },
    };
    channels.push(boom);
    try {
      await env.DB.prepare("INSERT INTO notification_prefs VALUES (?, 'mention', 'email', 1)")
        .bind(to)
        .run();
      expect(
        await deliverNotification(env, { kind: "mention", to, actor, dedupeKey: "e" }, NOW),
      ).toBe("stored");
    } finally {
      channels.pop();
    }
  });

  it("the email stub skips without error", async () => {
    const email = channels.find((c) => c.id === "email");
    expect(email?.enabled(env)).toBe(false);
    expect(await email?.deliver(env, {} as never, {} as never)).toBe("skipped");
  });

  it("a D1 failure is logged, not thrown", async () => {
    const broken = { ...env, DB: { batch: () => Promise.reject(new Error("d1 down")) } } as never;
    expect(
      await deliverNotification(broken, { kind: "mention", to, actor, dedupeKey: "d" }, NOW),
    ).toBe("error");
  });
});

describe("push queueing", () => {
  it("queues one outbox row per device with a wallet-free payload", async () => {
    await subscribe(to);
    await subscribe(to);
    expect(
      await deliverNotification(pushEnv, { kind: "mention", to, actor, dedupeKey: "p" }, NOW),
    ).toBe("stored");
    const out = await outbox();
    expect(out).toHaveLength(2);
    const payload = JSON.parse(out[0]?.payload ?? "{}");
    expect(payload.url.startsWith("/play")).toBe(true);
    expect(JSON.stringify(payload)).not.toContain(actor);
    expect(JSON.stringify(payload)).not.toContain(to);
  });

  it("sends nothing while the flags are off", async () => {
    await subscribe(to);
    await deliverNotification(env, { kind: "mention", to, actor, dedupeKey: "f" }, NOW);
    expect(await outbox()).toHaveLength(0);
    expect(await rows(to)).toHaveLength(1);
  });

  it("quiet hours hold the push until they end but keep the inbox row", async () => {
    await subscribe(to);
    // Quiet all day except a minute: NOW is inside the window for any offset.
    const localMin = ((Math.floor(NOW / 60) % 1440) + 1440) % 1440;
    const end = (localMin + 30) % 1440;
    await env.DB.prepare(
      `INSERT INTO notification_settings (wallet, quiet_start, quiet_end, tz_offset, updated_at)
       VALUES (?, ?, ?, 0, ?)`,
    )
      .bind(to, (localMin + 1439) % 1440, end, NOW)
      .run();
    expect(
      await deliverNotification(pushEnv, { kind: "mention", to, actor, dedupeKey: "q" }, NOW),
    ).toBe("stored");
    const out = await outbox();
    expect(out).toHaveLength(1);
    expect(out[0]?.next_at).toBe((Math.floor(NOW / 60) + 30) * 60);
  });

  it("pushes a group only once and caps pushes per day", async () => {
    await subscribe(to);
    const ref = { type: "post", id: "p9" };
    for (let i = 0; i < 3; i++)
      await deliverNotification(
        pushEnv,
        { kind: "comment", to, actor: randomAddress(), ref, dedupeKey: `c${i}` },
        NOW,
      );
    expect(await outbox()).toHaveLength(1);
    await env.DB.prepare("UPDATE notification_counters SET pushes = ? WHERE wallet = ?")
      .bind(DAILY_CAP.push, to)
      .run();
    await deliverNotification(pushEnv, { kind: "mention", to, actor, dedupeKey: "cap" }, NOW);
    expect(await outbox()).toHaveLength(1);
  });

  it("pause and digest hold pushes; urgent kinds skip the digest", async () => {
    await subscribe(to);
    await env.DB.prepare(
      `INSERT INTO notification_settings (wallet, digest, updated_at) VALUES (?, 1, ?)`,
    )
      .bind(to, NOW)
      .run();
    await deliverNotification(pushEnv, { kind: "comment", to, actor, dedupeKey: "dg" }, NOW);
    expect(await outbox()).toHaveLength(0);
    await deliverNotification(
      pushEnv,
      { kind: "dm", to, actor, dedupeKey: "dm1", ref: { type: "room", id: "r" } },
      NOW,
    );
    expect(await outbox()).toHaveLength(1);
    await env.DB.prepare("UPDATE notification_settings SET paused_until = ? WHERE wallet = ?")
      .bind(NOW + 3600, to)
      .run();
    await deliverNotification(
      pushEnv,
      { kind: "dm", to, actor, dedupeKey: "dm2", ref: { type: "room", id: "r2" } },
      NOW,
    );
    expect(await outbox()).toHaveLength(1);
  });
});

describe("caps leave account notices alone", () => {
  const fillInbox = () =>
    env.DB.batch(
      Array.from({ length: DAILY_CAP.inapp }, (_, i) =>
        env.DB.prepare(
          `INSERT INTO notifications (wallet, kind, group_key, count, created_at, updated_at)
           VALUES (?, 'system', ?, 1, ?, ?)`,
        ).bind(to, `g${i}`, NOW, NOW),
      ),
    );

  it("a full inbox still takes a moderation notice, an appeal result and a direct message", async () => {
    await fillInbox();
    expect(
      await deliverNotification(env, { kind: "mention", to, actor, dedupeKey: "spam" }, NOW),
    ).toBe("capped");
    for (const kind of ["moderation_notice", "appeal_result"] as const)
      expect(await deliverNotification(env, { kind, to, dedupeKey: `n:${kind}` }, NOW)).toBe(
        "stored",
      );
    expect(
      await deliverNotification(
        env,
        { kind: "dm", to, actor, ref: { type: "thread", id: "t1" }, dedupeKey: "dm:1" },
        NOW,
      ),
    ).toBe("stored");
  });

  it("a push-capped player still gets a moderation push", async () => {
    await subscribe(to);
    await env.DB.prepare("INSERT INTO notification_counters (wallet, day, pushes) VALUES (?, ?, ?)")
      .bind(to, Math.floor(NOW / 86400), DAILY_CAP.push)
      .run();
    await deliverNotification(pushEnv, { kind: "mention", to, actor, dedupeKey: "m" }, NOW);
    expect(await outbox()).toHaveLength(0);
    await deliverNotification(pushEnv, { kind: "moderation_notice", to, dedupeKey: "mod" }, NOW);
    expect(await outbox()).toHaveLength(1);
  });

  it("one actor can't fill a recipient's inbox: 10 a day, then capped, but not other actors", async () => {
    const outcomes: string[] = [];
    for (let i = 0; i < 12; i++)
      outcomes.push(
        await deliverNotification(env, { kind: "mention", to, actor, dedupeKey: `a${i}` }, NOW),
      );
    expect(outcomes.filter((o) => o === "capped")).toHaveLength(2);
    expect(
      await deliverNotification(
        env,
        { kind: "mention", to, actor: randomAddress(), dedupeKey: "other" },
        NOW,
      ),
    ).toBe("stored");
  });
});

describe("push labels", () => {
  it("the tag is a hash of the group key: no wallet, same group same tag", async () => {
    await subscribe(to);
    const owner = randomAddress();
    const bell = (key: string, at: number) =>
      deliverNotification(
        pushEnv,
        {
          kind: "followed_activity",
          to,
          actor: owner,
          dedupeKey: key,
          groupKey: `${owner}:1`,
          data: { text: "Perfect ticket: all five calls right" },
        },
        at,
      );
    await bell("perfect:1", NOW);
    const [first] = await outbox();
    const payload = JSON.parse(first?.payload ?? "{}");
    expect(payload.tag).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(first?.payload).not.toContain(owner);
    await env.DB.exec("DELETE FROM notifications");
    await env.DB.exec("DELETE FROM push_outbox");
    await bell("perfect:2", NOW + 1);
    expect(JSON.parse((await outbox())[0]?.payload ?? "{}").tag).toBe(payload.tag);
  });
});

describe("direct message floods", () => {
  it("one sender can't push more than 60 a day to one recipient, others still get through", async () => {
    await subscribe(to);
    const dm = (from: string, i: number) =>
      deliverNotification(
        pushEnv,
        {
          kind: "dm",
          to,
          actor: from,
          ref: { type: "thread", id: `t:${from}` },
          dedupeKey: `dm:${from}:${i}`,
        },
        NOW + i,
      );
    const outcomes: string[] = [];
    for (let i = 0; i < DM_ACTOR_DAILY_CAP + 5; i++) outcomes.push(await dm(actor, i));
    expect(outcomes.filter((o) => o === "capped")).toHaveLength(5);
    expect(outcomes.slice(0, DM_ACTOR_DAILY_CAP).every((o) => o !== "capped")).toBe(true);
    // Urgent pushes are bounded too: one per message at most, never past the cap.
    expect((await outbox()).length).toBeLessThanOrEqual(DM_ACTOR_DAILY_CAP);
    expect(await dm(randomAddress(), 0)).not.toBe("capped");
  });
});

describe("push without a secret", () => {
  it("queues nothing when the VAPID private key is empty or missing", async () => {
    await subscribe(to);
    const { enqueuePush } = await import("../src/notifications/push");
    const delivery = {
      id: null,
      wallet: to,
      kind: "system" as const,
      groupKey: "g",
      count: 1,
      title: "t",
      body: "b",
      url: "/",
      urgent: false,
    };
    const prefs = {
      settings: { ...DEFAULT_SETTINGS },
      channels: new Set(["push" as const]),
      pushesToday: 0,
      now: NOW,
    };
    for (const key of ["", undefined])
      expect(
        await enqueuePush({ ...pushEnv, VAPID_PRIVATE_KEY: key } as typeof env, delivery, prefs),
      ).toBe("skipped");
    expect(await outbox()).toHaveLength(0);
    expect(await enqueuePush(pushEnv, delivery, prefs)).toBe("sent");
  });
});
