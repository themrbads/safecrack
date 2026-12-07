import { env } from "cloudflare:test";
import {
  deriveWebhookSecret,
  verifyWebhookSignature,
  WEBHOOK_LIMITS,
} from "@safecrack/shared/webhooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { takeLimit } from "../src/lib/rate-limit";
import { deliverBatch } from "../src/webhooks/deliver";
import { fanOutEvents, QUEUE_BUDGET_KEY } from "../src/webhooks/fanout";
import { webhooksJob } from "../src/webhooks/job";
import { clearEndpointCache } from "../src/webhooks/store";
import { randomAddress } from "./helpers";
import {
  addEndpoint,
  batchOf,
  chainEvent,
  deliveries,
  developer,
  envWith,
  fakeQueue,
  type Json,
  message,
  POOL,
  resetQueueBudget,
  resetWebhooks,
  round,
  setProfile,
  stubFetch,
} from "./webhooks-helpers";

const NOW = 1_800_000_000_000; // ms
const none0 = { queued: 0, dead: 0, skipped: 0, deferred: 0 };
const MASTER = "test-webhook-master-secret";

beforeEach(async () => {
  await resetWebhooks();
  await resetQueueBudget();
});
afterEach(() => vi.restoreAllMocks());

async function setup(events?: string[]) {
  const dev = await developer();
  const ep = await addEndpoint(dev.cookie, { events });
  const q = fakeQueue();
  return { dev, ep, q, e: envWith(q) };
}

const settled = () =>
  chainEvent("VaultSettled", {
    ...round(),
    resultMask: 21,
    paidScore: 5,
    winners: 1,
    share: "10",
    pot: "25",
  });

describe("fan-out", () => {
  it("queues one delivery for a subscribed endpoint, and none when nobody subscribes", async () => {
    const none = fakeQueue();
    expect(await fanOutEvents(envWith(none), [settled()], NOW)).toEqual(none0);
    expect(none.sent).toHaveLength(0);

    const { ep, q, e } = await setup(["VaultSettled"]);
    clearEndpointCache();
    expect(await fanOutEvents(e, [settled()], NOW)).toEqual({ ...none0, queued: 1 });
    expect(q.sent).toHaveLength(1);
    const rows = await deliveries(ep.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "pending", attempts: 0, event_type: "VaultSettled" });
  });

  it("only sends the event types the endpoint chose, and skips types outside the eleven", async () => {
    const { q, e } = await setup(["VaultLocked"]);
    await fanOutEvents(
      e,
      [
        settled(),
        chainEvent("PotFunded", { pool: POOL, funder: randomAddress(), amount: "5" }),
        chainEvent("VaultLocked", round()),
      ],
      NOW,
    );
    expect(q.sent).toHaveLength(1);
    const [row] = await deliveries();
    expect(row?.event_type).toBe("VaultLocked");
  });

  it("is idempotent: the same event twice makes one delivery", async () => {
    const { q, e } = await setup(["VaultSettled"]);
    const ev = settled();
    await fanOutEvents(e, [ev], NOW);
    await fanOutEvents(e, [ev], NOW + 1000);
    expect(q.sent).toHaveLength(1);
    expect(await deliveries()).toHaveLength(1);
  });

  it("does nothing at all while the flag is off", async () => {
    const { q } = await setup(["VaultSettled"]);
    const off = envWith(q, undefined, { FEATURE_WEBHOOKS: "off" });
    expect(await fanOutEvents(off, [settled()], NOW)).toEqual(none0);
    expect(q.sent).toHaveLength(0);
    expect(await deliveries()).toHaveLength(0);
  });

  it("coalesces PrizePoolUpdated to one per pool per 30 seconds", async () => {
    const { q, e } = await setup(["PrizePoolUpdated"]);
    const up = (carry: string) => chainEvent("PrizePoolUpdated", { pool: POOL, carry });
    await fanOutEvents(e, [up("1"), up("2"), up("3")], NOW);
    await fanOutEvents(e, [up("4")], NOW + 10_000);
    expect(q.sent).toHaveLength(1);
    await fanOutEvents(e, [up("5")], NOW + 31_000);
    expect(q.sent).toHaveLength(2);
    const bodies = (await deliveries()).map((r) => JSON.parse(r.body).data.carry);
    expect(bodies.sort()).toEqual(["3", "5"]); // the last of the first batch, then the later one
  });

  it("marks deliveries dead (queue) when the queue is down, and sends nothing", async () => {
    const { q, e } = await setup(["VaultSettled"]);
    q.failNext = true;
    expect(await fanOutEvents(e, [settled()], NOW)).toEqual({ ...none0, dead: 1 });
    const [row] = await deliveries();
    expect(row).toMatchObject({ status: "dead", reason: "queue" });
  });
});

describe("budgets", () => {
  it("writes nothing when the developer's 500 a day are spent", async () => {
    const { dev, q, e } = await setup(["VaultSettled"]);
    await takeLimit(
      env,
      `webhooks:dev:${dev.wallet}`,
      WEBHOOK_LIMITS.deliveriesPerDeveloperPerDay,
      WEBHOOK_LIMITS.deliveriesPerDeveloperPerDay,
      86_400,
    );
    expect(await fanOutEvents(e, [settled()], NOW)).toEqual({ ...none0, skipped: 1 });
    expect(q.sent).toHaveLength(0);
    expect(await deliveries()).toHaveLength(0); // no D1 write at all
  });

  it("writes nothing when the shared Queues allowance is spent", async () => {
    const { q, e } = await setup(["VaultSettled"]);
    await takeLimit(env, QUEUE_BUDGET_KEY, 6_000, 6_000, 86_400);
    expect(await fanOutEvents(e, [settled()], NOW)).toEqual({ ...none0, skipped: 1 });
    expect(q.sent).toHaveLength(0);
    expect(await deliveries()).toHaveLength(0);
  });

  it("checks the caps before the insert: a busy chain over the cap costs no D1 batch", async () => {
    const { dev, e } = await setup(["VaultSettled"]);
    await takeLimit(env, `webhooks:dev:${dev.wallet}`, 500, 500, 86_400);
    let writes = 0;
    const db = new Proxy(env.DB, {
      get(t, k) {
        if (k === "batch" || k === "exec") writes++;
        const v = Reflect.get(t, k) as unknown;
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    const events = Array.from({ length: 40 }, () => settled());
    expect(await fanOutEvents({ ...e, DB: db }, events, NOW)).toEqual({ ...none0, skipped: 40 });
    expect(writes).toBe(0);
  });

  it("charges 3 operations per queued delivery and 1 per retry", async () => {
    const { q, e } = await setup(["VaultSettled"]);
    await takeLimit(env, QUEUE_BUDGET_KEY, 5_995, 6_000, 86_400); // 5 left
    await fanOutEvents(e, [settled()], NOW); // 3 spent, 2 left
    expect(q.sent).toHaveLength(1);
    await fanOutEvents(e, [settled()], NOW); // needs 3, only 2 left: skipped, not written
    expect(q.sent).toHaveLength(1);
    expect(await deliveries()).toHaveLength(1);
  });

  it("serves at most 10 developers per invocation and hands the rest on in one message", async () => {
    const q = fakeQueue();
    const e = envWith(q);
    for (let i = 0; i < 12; i++) {
      const dev = await developer();
      await addEndpoint(dev.cookie, { events: ["VaultSettled"] });
    }
    const first = await fanOutEvents(e, [settled()], NOW);
    expect(first).toEqual({ ...none0, queued: 10, deferred: 2 });
    const fan = q.sent.filter((m) => m.fan);
    expect(fan).toHaveLength(1);
    expect(fan[0]?.fan?.devs).toHaveLength(2);
    expect(await deliveries()).toHaveLength(10);

    // The later invocation serves the other two; nobody gets a second copy.
    const msg = { ...message("x"), body: fan[0] } as unknown as ReturnType<typeof message>;
    await deliverBatch(batchOf(msg), e, NOW);
    expect(msg.acked).toBe(true);
    const rows = await deliveries();
    expect(rows).toHaveLength(12);
    expect(new Set(rows.map((r) => r.endpoint_id)).size).toBe(12);
  });

  it("drops the hand-over (and says so) when the queue allowance is spent", async () => {
    const q = fakeQueue();
    const e = envWith(q);
    for (let i = 0; i < 11; i++) {
      const dev = await developer();
      await addEndpoint(dev.cookie, { events: ["VaultSettled"] });
    }
    await takeLimit(env, QUEUE_BUDGET_KEY, 5_970, 6_000, 86_400); // 30 left: exactly 10 deliveries
    expect(await fanOutEvents(e, [settled()], NOW)).toEqual({ ...none0, queued: 10, skipped: 1 });
    expect(q.sent.some((m) => m.fan)).toBe(false);
  });
});

describe("delivery", () => {
  async function queued() {
    const s = await setup(["VaultSettled"]);
    await fanOutEvents(s.e, [settled()], NOW);
    const [row] = await deliveries(s.ep.id);
    return { ...s, row: row as Json, msg: message(row.id) };
  }

  it("signs the exact body, sends the headers, never follows redirects, and marks it ok", async () => {
    const { ep, e, row, msg } = await queued();
    const f = stubFetch(() => new Response("ok", { status: 200 }));
    await deliverBatch(batchOf(msg), e, NOW);
    expect(msg.acked).toBe(true);
    expect(f.calls).toHaveLength(1);
    const call = f.calls[0] as { url: string; init: Json };
    expect(call.url).toBe("https://hooks.example.com/safecrack");
    expect(call.init.redirect).toBe("manual");
    expect(call.init.body).toBe(row.body);
    const h = call.init.headers as Record<string, string>;
    expect(h["safecrack-event-id"]).toBe(row.event_id);
    expect(h["safecrack-event-type"]).toBe("VaultSettled");
    expect(h["safecrack-delivery-attempt"]).toBe("1");
    const secret = await deriveWebhookSecret(MASTER, ep.id, 1);
    const t = Math.floor(NOW / 1000);
    expect(
      (
        await verifyWebhookSignature(call.init.body, h["safecrack-signature"] as string, secret, {
          now: t,
        })
      ).ok,
    ).toBe(true);
    // A tampered body and the wrong secret do not verify.
    expect(
      (
        await verifyWebhookSignature(
          `${call.init.body} `,
          h["safecrack-signature"] as string,
          secret,
          { now: t },
        )
      ).ok,
    ).toBe(false);
    expect(
      (
        await verifyWebhookSignature(
          call.init.body,
          h["safecrack-signature"] as string,
          "whsec_x",
          { now: t },
        )
      ).ok,
    ).toBe(false);
    const [after] = await deliveries();
    expect(after).toMatchObject({ status: "ok", attempts: 1, last_status: 200, last_error: null });
  });

  it("walks the retry schedule 10 s, 1 min, 10 min, 1 h, 6 h, then goes dead and into the DLQ", async () => {
    const { ep, q, row } = await queued();
    const dlq = fakeQueue<{ d: string; endpoint: string; reason: string }>();
    const e = envWith(q, dlq);
    const f = stubFetch(() => new Response("nope", { status: 500 }));
    const delays: (number | undefined)[] = [];
    let now = NOW;
    for (let attempt = 1; attempt <= 5; attempt++) {
      const m = message(row.id);
      await deliverBatch(batchOf(m), e, now);
      expect(m.acked).toBe(false);
      delays.push(m.retried);
      const [r] = await deliveries();
      expect(r).toMatchObject({
        status: "retrying",
        attempts: attempt,
        last_status: 500,
        last_error: "http 500",
      });
      expect(r?.next_at).toBe(Math.floor(now / 1000) + (m.retried as number));
      now += (m.retried as number) * 1000;
    }
    expect(delays).toEqual([10, 60, 600, 3_600, 21_600]);
    const last = message(row.id);
    await deliverBatch(batchOf(last), e, now);
    expect(last.acked).toBe(true);
    expect(last.retried).toBeUndefined();
    expect((await deliveries())[0]).toMatchObject({
      status: "dead",
      reason: "retries",
      attempts: 6,
    });
    expect(dlq.sent).toEqual([{ d: row.id, endpoint: ep.id, reason: "retries" }]);
    // Same event id on every attempt, attempt counting up 1..6.
    expect(f.calls).toHaveLength(6);
    expect(new Set(f.calls.map((c) => (c.init.headers as Json)["safecrack-event-id"]))).toEqual(
      new Set([row.event_id]),
    );
    expect(f.calls.map((c) => (c.init.headers as Json)["safecrack-delivery-attempt"])).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
    ]);
    // The endpoint counts one failed delivery and remembers when failing began.
    const e1 = await env.DB.prepare("SELECT * FROM webhook_endpoints WHERE id = ?")
      .bind(ep.id)
      .first<Json>();
    expect(e1).toMatchObject({ consecutive_failures: 1, active: 1 });
    expect(e1?.first_failure_at).toBe(Math.floor(NOW / 1000));
  });

  it("recovers: a later success resets the failure run", async () => {
    const { ep, e, row } = await queued();
    let status = 503;
    stubFetch(() => new Response(null, { status }));
    await deliverBatch(batchOf(message(row.id)), e, NOW);
    status = 200;
    await deliverBatch(batchOf(message(row.id)), e, NOW + 10_000);
    const e1 = await env.DB.prepare("SELECT * FROM webhook_endpoints WHERE id = ?")
      .bind(ep.id)
      .first<Json>();
    expect(e1).toMatchObject({ consecutive_failures: 0, first_failure_at: null });
    expect((await deliveries())[0]).toMatchObject({ status: "ok", attempts: 2 });
  });

  it("treats a redirect as a failure and a timeout as a timeout", async () => {
    const { e, row } = await queued();
    stubFetch(
      () => new Response(null, { status: 302, headers: { location: "https://10.0.0.1/" } }),
    );
    await deliverBatch(batchOf(message(row.id)), e, NOW);
    expect((await deliveries())[0]).toMatchObject({
      status: "retrying",
      last_status: 302,
      last_error: "redirect 302",
    });
    vi.restoreAllMocks();
    stubFetch(() => {
      throw Object.assign(new Error("slow"), { name: "TimeoutError" });
    });
    await deliverBatch(batchOf(message(row.id)), e, NOW + 10_000);
    expect((await deliveries())[0]).toMatchObject({
      last_status: null,
      last_error: "timeout",
      attempts: 2,
    });
  });

  it("disables the endpoint at once on 410 Gone", async () => {
    const { ep, e, row } = await queued();
    stubFetch(() => new Response(null, { status: 410 }));
    const m = message(row.id);
    await deliverBatch(batchOf(m), e, NOW);
    expect(m.acked).toBe(true);
    expect((await deliveries())[0]).toMatchObject({ status: "dead", reason: "gone" });
    const e1 = await env.DB.prepare(
      "SELECT active, disabled_reason FROM webhook_endpoints WHERE id = ?",
    )
      .bind(ep.id)
      .first<Json>();
    expect(e1).toEqual({ active: 0, disabled_reason: "gone" });
  });

  it("a queue message delivered twice never sends again once the delivery is ok", async () => {
    const { e, row } = await queued();
    const f = stubFetch(() => new Response(null, { status: 200 }));
    await deliverBatch(batchOf(message(row.id)), e, NOW);
    const again = message(row.id);
    await deliverBatch(batchOf(again), e, NOW + 1);
    expect(again.acked).toBe(true);
    expect(f.calls).toHaveLength(1);
  });

  it("a duplicate of a retrying message sends again with the same event id and the next attempt", async () => {
    const { e, row } = await queued();
    const f = stubFetch(() => new Response(null, { status: 500 }));
    await deliverBatch(batchOf(message(row.id)), e, NOW);
    await deliverBatch(batchOf(message(row.id)), e, NOW + 1_000);
    const ids = f.calls.map((c) => (c.init.headers as Json)["safecrack-event-id"]);
    expect(ids).toEqual([row.event_id, row.event_id]);
    expect(f.calls.map((c) => (c.init.headers as Json)["safecrack-delivery-attempt"])).toEqual([
      "1",
      "2",
    ]);
  });

  it("gives up with dead:budget when a retry cannot be paid for", async () => {
    const { e, row } = await queued();
    await takeLimit(env, QUEUE_BUDGET_KEY, 6_000, 6_000, 86_400);
    stubFetch(() => new Response(null, { status: 500 }));
    const m = message(row.id);
    await deliverBatch(batchOf(m), e, NOW);
    expect(m.acked).toBe(true);
    expect((await deliveries())[0]).toMatchObject({
      status: "dead",
      reason: "budget",
      attempts: 1,
    });
  });

  it("never sends to a URL that now breaks the rules, and does not send while the flag is off", async () => {
    const { ep, e, row } = await queued();
    await env.DB.prepare("UPDATE webhook_endpoints SET url = 'https://10.0.0.1/x' WHERE id = ?")
      .bind(ep.id)
      .run();
    const f = stubFetch(() => new Response(null, { status: 200 }));
    await deliverBatch(batchOf(message(row.id)), e, NOW);
    expect(f.calls).toHaveLength(0);
    expect((await deliveries())[0]).toMatchObject({ status: "dead", reason: "blocked_url" });

    await env.DB.prepare("UPDATE webhook_deliveries SET status = 'pending'").run();
    await env.DB.prepare("UPDATE webhook_endpoints SET url = 'https://hooks.example.com/a'").run();
    const off = envWith(fakeQueue(), undefined, { FEATURE_WEBHOOKS: "off" });
    await deliverBatch(batchOf(message(row.id)), off, NOW);
    expect(f.calls).toHaveLength(0);
  });

  it("one slow or failing endpoint does not stop the others in the batch", async () => {
    const dev = await developer();
    const a = await addEndpoint(dev.cookie, {
      url: "https://a.example.com/h",
      events: ["VaultSettled"],
    });
    const b = await addEndpoint(dev.cookie, {
      url: "https://b.example.com/h",
      events: ["VaultSettled"],
    });
    const q = fakeQueue();
    const e = envWith(q);
    await fanOutEvents(e, [settled()], NOW);
    const rows = await deliveries();
    expect(rows).toHaveLength(2);
    stubFetch((c) =>
      c.url.includes("a.example")
        ? new Response(null, { status: 500 })
        : new Response(null, { status: 200 }),
    );
    const ms = rows.map((r) => message(r.id));
    await deliverBatch(batchOf(...ms), e, NOW);
    const by = Object.fromEntries((await deliveries()).map((r) => [r.endpoint_id, r.status]));
    expect(by).toEqual({ [a.id]: "retrying", [b.id]: "ok" });
  });
});

describe("secrets and rotation", () => {
  it("sends two signatures during the 24 h grace and one after", async () => {
    const dev = await developer();
    const ep = await addEndpoint(dev.cookie, { events: ["VaultSettled"] });
    const { api } = await import("./helpers");
    const rot = (await (
      await api(`/api/v1/developer/webhooks/${ep.id}/rotate`, { body: {}, cookie: dev.cookie })
    ).json()) as Json;
    expect(rot.secret).not.toBe(ep.secret);
    const q = fakeQueue();
    const e = envWith(q);
    await fanOutEvents(e, [settled()], NOW);
    const [row] = await deliveries();
    const f = stubFetch(() => new Response(null, { status: 200 }));
    const nowMs = Date.now(); // the rotation used the real clock
    await deliverBatch(batchOf(message((row as Json).id)), e, nowMs);
    const h = (f.calls[0]!.init.headers as Json)["safecrack-signature"] as string;
    expect(h.match(/v1=/g)).toHaveLength(2);
    const body = f.calls[0]?.init.body as string;
    const t = Math.floor(nowMs / 1000);
    expect((await verifyWebhookSignature(body, h, ep.secret, { now: t })).ok).toBe(true);
    expect((await verifyWebhookSignature(body, h, rot.secret, { now: t })).ok).toBe(true);

    // After the grace window only the new secret signs.
    await env.DB.prepare("UPDATE webhook_endpoints SET previous_secret_until = ? WHERE id = ?")
      .bind(t - 1, ep.id)
      .run();
    await env.DB.prepare("UPDATE webhook_deliveries SET status = 'pending', attempts = 0").run();
    await deliverBatch(batchOf(message((row as Json).id)), e, nowMs);
    const h2 = (f.calls[1]!.init.headers as Json)["safecrack-signature"] as string;
    expect(h2.match(/v1=/g)).toHaveLength(1);
    expect((await verifyWebhookSignature(body, h2, ep.secret, { now: t })).ok).toBe(false);
    expect((await verifyWebhookSignature(body, h2, rot.secret, { now: t })).ok).toBe(true);
  });
});

describe("privacy", () => {
  const owner = randomAddress();
  const ticket = randomAddress();
  const win = () => chainEvent("WinnerIdentified", { ...round(), ticket, owner, score: 5 });

  it("a hidden-wallet winner carries no wallet, no handle and no ticket address", async () => {
    await setProfile(owner, { handle: "ghost", name: "Ghost", hidden: true });
    const { e } = await setup(["WinnerIdentified"]);
    await fanOutEvents(e, [win()], NOW);
    const [row] = await deliveries();
    const text = (row as Json).body as string;
    expect(text).not.toContain(owner);
    expect(text).not.toContain(ticket);
    expect(text).not.toContain("ghost");
    expect(text).not.toContain("Ghost");
    const body = JSON.parse(text);
    expect(body.data.player).toEqual({
      hidden: true,
      displayName: "Hidden player",
      handle: null,
      avatar: "ring-0",
      wallet: null,
    });
    expect(body.data.ticket).toBeNull();
  });

  it("a public player shows their card and ticket", async () => {
    await setProfile(owner, { handle: "pat", name: "Pat" });
    const { e } = await setup(["WinnerIdentified"]);
    await fanOutEvents(e, [win()], NOW);
    const body = JSON.parse(((await deliveries())[0] as Json).body);
    expect(body.data.player).toMatchObject({
      hidden: false,
      handle: "pat",
      displayName: "Pat",
      wallet: owner,
    });
    expect(body.data.ticket).toBe(ticket);
  });

  it("a private profile still gets a WinnerIdentified, but no AchievementUnlocked", async () => {
    await setProfile(owner, { handle: "quiet", private: true });
    const { e } = await setup(["WinnerIdentified", "AchievementUnlocked"]);
    await fanOutEvents(
      e,
      [win(), chainEvent("AchievementUnlocked", { user: owner, achievementId: "first-win" })],
      NOW,
    );
    expect((await deliveries()).map((r) => r.event_type)).toEqual(["WinnerIdentified"]);
  });

  it("a hidden player's ticket events carry no wallet either", async () => {
    await setProfile(owner, { hidden: true });
    const { e } = await setup(["TicketSubmitted", "TicketConfirmed"]);
    await fanOutEvents(
      e,
      [
        chainEvent("TicketSubmitted", { ...round(), ticket, owner, picks: 21 }),
        chainEvent("TicketConfirmed", { ...round(), ticket, owner, picks: 21, poster: owner }),
      ],
      NOW,
    );
    const rows = await deliveries();
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect((r as Json).body).not.toContain(owner);
      expect((r as Json).body).not.toContain(ticket);
    }
  });

  it("a wallet with no profile at all is shown (their address is already public on chain)", async () => {
    const { e } = await setup(["TicketSubmitted"]);
    await fanOutEvents(
      e,
      [chainEvent("TicketSubmitted", { ...round(), ticket, owner, picks: 3 })],
      NOW,
    );
    const body = JSON.parse(((await deliveries())[0] as Json).body);
    expect(body.data.player.wallet).toBe(owner);
  });
});

describe("cron job", () => {
  const tick = (n: number) => n * 60_000;

  it("switches off an endpoint after 20 failed deliveries, or 3 days of failing, on tick % 5", async () => {
    const dev = await developer();
    const a = await addEndpoint(dev.cookie, { url: "https://a.example.com/h" });
    const b = await addEndpoint(dev.cookie, { url: "https://b.example.com/h" });
    const c = await addEndpoint(dev.cookie, { url: "https://c.example.com/h" });
    const now = Math.floor(tick(1_000_000) / 1000);
    await env.DB.prepare("UPDATE webhook_endpoints SET consecutive_failures = 20 WHERE id = ?")
      .bind(a.id)
      .run();
    await env.DB.prepare(
      "UPDATE webhook_endpoints SET consecutive_failures = 3, first_failure_at = ? WHERE id = ?",
    )
      .bind(now - 3 * 86_400, b.id)
      .run();
    await env.DB.prepare(
      "UPDATE webhook_endpoints SET consecutive_failures = 19, first_failure_at = ? WHERE id = ?",
    )
      .bind(now - 3600, c.id)
      .run();
    await webhooksJob.run(env, {} as ExecutionContext, tick(1_000_001)); // tick % 5 === 1: nothing
    expect(
      (
        await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM webhook_endpoints WHERE active = 0",
        ).first<Json>()
      ).n,
    ).toBe(0);
    await webhooksJob.run(env, {} as ExecutionContext, tick(1_000_000)); // % 5 === 0
    const rows = await env.DB.prepare(
      "SELECT id, active, disabled_reason FROM webhook_endpoints",
    ).all<Json>();
    const by = Object.fromEntries(rows.results.map((r) => [r.id, [r.active, r.disabled_reason]]));
    expect(by).toEqual({ [a.id]: [0, "failing"], [b.id]: [0, "failing"], [c.id]: [1, null] });
  });

  it("keeps the last 100 deliveries per endpoint and closes lost ones, on tick % 60 === 1", async () => {
    const dev = await developer();
    const ep = await addEndpoint(dev.cookie);
    const now = Math.floor(tick(1_000_021) / 1000);
    const stmts = [];
    for (let i = 0; i < 130; i++) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO webhook_deliveries (id, endpoint_id, event_id, event_type, status, attempts, body, created_at, updated_at)
           VALUES (?, ?, ?, 'VaultLocked', 'ok', 1, '{}', ?, ?)`,
        ).bind(`dl_${i}`, ep.id, `e${i}`, now - 1000 + i, now - 1000 + i),
      );
    }
    stmts.push(
      env.DB.prepare(
        `INSERT INTO webhook_deliveries (id, endpoint_id, event_id, event_type, status, attempts, body, created_at, updated_at)
         VALUES ('dl_lost', ?, 'lost', 'VaultLocked', 'retrying', 2, '{}', ?, ?)`,
      ).bind(ep.id, now - 500, now - 2 * 86_400),
    );
    await env.DB.batch(stmts);
    expect(1_000_021 % 60).toBe(1);
    await webhooksJob.run(env, {} as ExecutionContext, tick(1_000_021));
    const n = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM webhook_deliveries WHERE endpoint_id = ?",
    )
      .bind(ep.id)
      .first<Json>();
    expect(n.n).toBe(100);
    const lost = await env.DB.prepare(
      "SELECT status, reason FROM webhook_deliveries WHERE id = 'dl_lost'",
    ).first<Json>();
    expect(lost).toEqual({ status: "dead", reason: "stale" });
  });

  it("does nothing while the flag is off", async () => {
    const dev = await developer();
    const a = await addEndpoint(dev.cookie);
    await env.DB.prepare("UPDATE webhook_endpoints SET consecutive_failures = 50 WHERE id = ?")
      .bind(a.id)
      .run();
    await webhooksJob.run(
      { ...env, FEATURE_WEBHOOKS: "off" } as never,
      {} as ExecutionContext,
      tick(1_000_000),
    );
    expect(
      (
        await env.DB.prepare("SELECT active FROM webhook_endpoints WHERE id = ?")
          .bind(a.id)
          .first<Json>()
      ).active,
    ).toBe(1);
  });
});
