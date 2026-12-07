import { env } from "cloudflare:test";
import { deriveWebhookSecret, WEBHOOK_LIMITS } from "@safecrack/shared/webhooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkWebhookUrl } from "../src/webhooks/ssrf";
import { api, randomAddress } from "./helpers";
import {
  developerWith as publicDeveloper,
  makeKey,
  pubGet,
  resetPublicApi,
  withEnv,
} from "./public-helpers";
import {
  addEndpoint,
  chainEvent,
  deliveries,
  developer,
  HOOK,
  type Json,
  POOL,
  resetQueueBudget,
  resetWebhooks,
  round,
  setProfile,
  stubFetch,
} from "./webhooks-helpers";
import { user } from "./chat-helpers";

const BASE = "/api/v1/developer/webhooks";

beforeEach(async () => {
  await resetWebhooks();
  await resetQueueBudget();
});
afterEach(() => vi.restoreAllMocks());

describe("flag", () => {
  it("answers 404 on every webhook route and on the poll when the flag is off (or not exactly on)", async () => {
    const dev = await developer();
    for (const v of ["off", "", "true", "ON"]) {
      const list = await withEnv(
        BASE,
        { FEATURE_WEBHOOKS: v },
        { headers: { cookie: dev.cookie } },
      );
      expect(list.status).toBe(404);
      const make = await withEnv(
        BASE,
        { FEATURE_WEBHOOKS: v },
        {
          method: "POST",
          headers: { cookie: dev.cookie, "content-type": "application/json" },
          body: JSON.stringify({ url: HOOK }),
        },
      );
      expect(make.status).toBe(404);
      const poll = await withEnv("/api/v1/public/events", { FEATURE_WEBHOOKS: v });
      expect(poll.status).toBe(404);
    }
    expect((await api(BASE, { cookie: dev.cookie })).status).toBe(200);
  });
});

describe("SSRF rules", () => {
  const bad = [
    "http://hooks.example.com/x",
    "https://localhost/x",
    "https://localhost./x",
    "https://app.localhost/x",
    "https://10.0.0.1/x",
    "https://127.0.0.1/x",
    "https://127.1/x",
    "https://2130706433/x",
    "https://0x7f000001/x",
    "https://[::1]/x",
    "https://[::ffff:10.0.0.1]/x",
    "https://169.254.169.254/latest/meta-data",
    "https://example.com:8443/x",
    "https://user:pass@example.com/x",
    "https://example.com/x#frag",
    "https://printer.local/x",
    "https://db.internal/x",
    "https://thing.workers.dev/x",
    "https://example.com./x",
    "https://nodots/x",
    "ftp://example.com/x",
    "not a url",
    `https://example.com/${"a".repeat(600)}`,
  ];
  it.each(bad)("refuses %s", (u) => {
    expect(checkWebhookUrl(u).ok).toBe(false);
  });
  it("accepts a normal https URL, port 443 and punycode names", () => {
    expect(checkWebhookUrl("https://hooks.example.com/safecrack?x=1").ok).toBe(true);
    expect(checkWebhookUrl("https://hooks.example.com:443/a").ok).toBe(true);
    expect(checkWebhookUrl("https://bücher.example/a").ok).toBe(true);
  });
  it("is enforced when an endpoint is made and when it is changed", async () => {
    const dev = await developer();
    for (const url of ["https://10.0.0.1/x", "http://example.com/x"]) {
      const res = await api(BASE, { body: { url }, cookie: dev.cookie });
      expect(res.status).toBe(400);
    }
    const ep = await addEndpoint(dev.cookie);
    const res = await api(`${BASE}/${ep.id}`, {
      method: "PATCH",
      body: { url: "https://localhost/x" },
      cookie: dev.cookie,
    });
    expect(res.status).toBe(400);
  });
});

describe("endpoints", () => {
  it("shows the secret once, derived from the master key, and never again", async () => {
    const dev = await developer();
    const ep = await addEndpoint(dev.cookie, {
      events: ["VaultSettled", "VaultLocked"],
      description: "prod",
    });
    expect(ep.secret).toBe(await deriveWebhookSecret("test-webhook-master-secret", ep.id, 1));
    expect(ep.endpoint).toMatchObject({
      events: ["VaultSettled", "VaultLocked"],
      description: "prod",
      active: true,
      secretVersion: 1,
    });
    const list = await api(BASE, { cookie: dev.cookie });
    const text = await list.text();
    expect(text).not.toContain(ep.secret);
    expect(text).not.toContain("whsec_");
    expect(list.headers.get("cache-control")).toContain("no-store");
    // Nothing secret is in D1.
    const row = await env.DB.prepare("SELECT * FROM webhook_endpoints WHERE id = ?")
      .bind(ep.id)
      .first();
    expect(JSON.stringify(row)).not.toContain(ep.secret);
  });

  it("subscribes to all eleven events by default and rejects unknown ones", async () => {
    const dev = await developer();
    const ep = await addEndpoint(dev.cookie);
    expect(ep.endpoint.events).toHaveLength(11);
    const res = await api(BASE, { body: { url: HOOK, events: ["Nope"] }, cookie: dev.cookie });
    expect(res.status).toBe(400);
    const empty = await api(BASE, { body: { url: HOOK, events: [] }, cookie: dev.cookie });
    expect(empty.status).toBe(400);
  });

  it("allows 5 endpoints per developer and a 6th gets 409", async () => {
    const dev = await developer();
    for (let i = 0; i < WEBHOOK_LIMITS.endpointsPerDeveloper; i++) {
      await addEndpoint(dev.cookie, { url: `https://h${i}.example.com/x` });
    }
    const res = await api(BASE, { body: { url: "https://h9.example.com/x" }, cookie: dev.cookie });
    expect(res.status).toBe(409);
  });

  it("needs a signed-in developer, and one developer cannot touch another's endpoint", async () => {
    expect((await api(BASE)).status).toBe(401);
    const nobody = await user(); // signed in but not registered
    expect((await api(BASE, { cookie: nobody.cookie })).status).toBe(404);
    const a = await developer();
    const b = await developer();
    const ep = await addEndpoint(a.cookie);
    for (const [method, path, body] of [
      ["PATCH", `${BASE}/${ep.id}`, { active: false }],
      ["DELETE", `${BASE}/${ep.id}`, undefined],
      ["POST", `${BASE}/${ep.id}/rotate`, {}],
      ["POST", `${BASE}/${ep.id}/test`, {}],
      ["GET", `${BASE}/${ep.id}/deliveries`, undefined],
    ] as const) {
      const res = await api(path, { method, body, cookie: b.cookie });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
  });

  it("updates, switches off and on, and deletes with its log", async () => {
    const dev = await developer();
    const ep = await addEndpoint(dev.cookie);
    const upd = await api(`${BASE}/${ep.id}`, {
      method: "PATCH",
      body: { events: ["VaultLocked"], active: false },
      cookie: dev.cookie,
    });
    expect(((await upd.json()) as Json).endpoint).toMatchObject({
      events: ["VaultLocked"],
      active: false,
      disabledReason: "developer",
    });
    const on = await api(`${BASE}/${ep.id}`, {
      method: "PATCH",
      body: { active: true },
      cookie: dev.cookie,
    });
    expect(((await on.json()) as Json).endpoint).toMatchObject({
      active: true,
      disabledAt: null,
      consecutiveFailures: 0,
    });
    const del = await api(`${BASE}/${ep.id}`, { method: "DELETE", cookie: dev.cookie });
    expect(del.status).toBe(204);
    expect(
      ((await (await api(BASE, { cookie: dev.cookie })).json()) as Json).endpoints,
    ).toHaveLength(0);
  });

  it("rotates the secret: a new one is shown, the version goes up, the old one is remembered for 24 h", async () => {
    const dev = await developer();
    const ep = await addEndpoint(dev.cookie);
    const res = await api(`${BASE}/${ep.id}/rotate`, { body: {}, cookie: dev.cookie });
    const j = (await res.json()) as Json;
    expect(j.secret).toBe(await deriveWebhookSecret("test-webhook-master-secret", ep.id, 2));
    expect(j.endpoint.secretVersion).toBe(2);
    expect(j.endpoint.previousSecretUntil).toBeGreaterThan(
      Math.floor(Date.now() / 1000) + 23 * 3600,
    );
  });

  it("503s with a clear message when the master secret is not set", async () => {
    const dev = await developer();
    const res = await withEnv(
      BASE,
      { WEBHOOK_MASTER_SECRET: "" },
      {
        method: "POST",
        headers: { cookie: dev.cookie, "content-type": "application/json" },
        body: JSON.stringify({ url: HOOK }),
      },
    );
    expect(res.status).toBe(503);
  });
});

describe("test button", () => {
  it("sends a signed Ping and reports what the endpoint answered", async () => {
    const dev = await developer();
    const ep = await addEndpoint(dev.cookie);
    const f = stubFetch(() => new Response("hi", { status: 202 }));
    const res = await api(`${BASE}/${ep.id}/test`, { body: {}, cookie: dev.cookie });
    expect(await res.json()).toMatchObject({ ok: true, status: 202, error: null });
    const call = f.calls[0];
    expect(call?.init.headers["safecrack-event-type"]).toBe("Ping");
    expect(JSON.parse(call?.init.body as string)).toMatchObject({ type: "Ping", source: "app" });
  });

  it("shows a failure plainly, and does not send to a URL that breaks the rules", async () => {
    const dev = await developer();
    const ep = await addEndpoint(dev.cookie);
    stubFetch(() => new Response("no", { status: 500 }));
    expect(
      await (await api(`${BASE}/${ep.id}/test`, { body: {}, cookie: dev.cookie })).json(),
    ).toMatchObject({
      ok: false,
      status: 500,
      error: "http 500",
    });
    vi.restoreAllMocks();
    await env.DB.prepare("UPDATE webhook_endpoints SET url = 'https://127.0.0.1/x' WHERE id = ?")
      .bind(ep.id)
      .run();
    const f = stubFetch(() => new Response(null, { status: 200 }));
    const blocked = (await (
      await api(`${BASE}/${ep.id}/test`, { body: {}, cookie: dev.cookie })
    ).json()) as Json;
    expect(blocked.ok).toBe(false);
    expect(f.calls).toHaveLength(0);
  });

  it("is limited to 6 a minute", async () => {
    const dev = await developer();
    const ep = await addEndpoint(dev.cookie);
    stubFetch(() => new Response(null, { status: 200 }));
    let last = 200;
    for (let i = 0; i < 7; i++)
      last = (await api(`${BASE}/${ep.id}/test`, { body: {}, cookie: dev.cookie })).status;
    expect(last).toBe(429);
  });
});

describe("delivery log and replay", () => {
  async function dead() {
    const dev = await developer();
    const ep = await addEndpoint(dev.cookie);
    const now = Math.floor(Date.now() / 1000);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = `dl_t${i}_${Math.random().toString(16).slice(2, 8)}`;
      ids.push(id);
      await env.DB.prepare(
        `INSERT INTO webhook_deliveries (id, endpoint_id, event_id, event_type, status, attempts, reason, last_status, body, created_at, updated_at)
         VALUES (?, ?, ?, 'VaultLocked', ?, 6, 'retries', 500, '{"id":"x"}', ?, ?)`,
      )
        .bind(id, ep.id, `ev${i}`, i === 2 ? "ok" : "dead", now - 10 + i, now)
        .run();
    }
    return { dev, ep, ids };
  }

  it("lists newest first, filters by status, pages with a cursor, and never shows the body", async () => {
    const { dev, ep } = await dead();
    const res = await api(`${BASE}/${ep.id}/deliveries?limit=2`, { cookie: dev.cookie });
    const j = (await res.json()) as Json;
    expect(j.data.map((d: Json) => d.eventId)).toEqual(["ev2", "ev1"]);
    expect(j.next).not.toBeNull();
    expect(JSON.stringify(j)).not.toContain('"body"');
    const page2 = (await (
      await api(`${BASE}/${ep.id}/deliveries?limit=2&cursor=${j.next}`, { cookie: dev.cookie })
    ).json()) as Json;
    expect(page2.data.map((d: Json) => d.eventId)).toEqual(["ev0"]);
    const only = (await (
      await api(`${BASE}/${ep.id}/deliveries?status=dead`, { cookie: dev.cookie })
    ).json()) as Json;
    expect(only.data).toHaveLength(2);
    expect(only.data[0]).toMatchObject({
      status: "dead",
      reason: "retries",
      lastStatus: 500,
      attempts: 6,
    });
  });

  it("replays a dead delivery once, back to pending with a queue message", async () => {
    const { dev, ids } = await dead();
    const sent: unknown[] = [];
    const q = { send: async (b: unknown) => void sent.push(b), sendBatch: async () => {} };
    const res = await withEnv(
      `${BASE}/deliveries/${ids[0]}/replay`,
      { WEBHOOKS: q as never },
      { method: "POST", headers: { cookie: dev.cookie } },
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).delivery).toMatchObject({
      status: "pending",
      attempts: 0,
      reason: null,
    });
    expect(sent).toEqual([{ d: ids[0] }]);
    // Not dead any more: a second replay is refused.
    const again = await withEnv(
      `${BASE}/deliveries/${ids[0]}/replay`,
      { WEBHOOKS: q as never },
      { method: "POST", headers: { cookie: dev.cookie } },
    );
    expect(again.status).toBe(409);
    // A delivery that worked cannot be replayed either.
    const ok = await api(`${BASE}/deliveries/${ids[2]}/replay`, {
      method: "POST",
      cookie: dev.cookie,
    });
    expect(ok.status).toBe(409);
  });

  it("refuses to replay another developer's delivery, or into a switched-off endpoint", async () => {
    const { dev, ep, ids } = await dead();
    const other = await developer();
    expect(
      (await api(`${BASE}/deliveries/${ids[0]}/replay`, { method: "POST", cookie: other.cookie }))
        .status,
    ).toBe(404);
    await api(`${BASE}/${ep.id}`, { method: "PATCH", body: { active: false }, cookie: dev.cookie });
    expect(
      (await api(`${BASE}/deliveries/${ids[0]}/replay`, { method: "POST", cookie: dev.cookie }))
        .status,
    ).toBe(409);
  });

  it("allows 20 replays a day", async () => {
    const dev = await developer();
    const ep = await addEndpoint(dev.cookie);
    const now = Math.floor(Date.now() / 1000);
    const stmts = [];
    for (let i = 0; i < 22; i++) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO webhook_deliveries (id, endpoint_id, event_id, event_type, status, attempts, reason, body, created_at, updated_at)
           VALUES (?, ?, ?, 'VaultLocked', 'dead', 6, 'retries', '{}', ?, ?)`,
        ).bind(`dl_r${i}`, ep.id, `r${i}`, now, now),
      );
    }
    await env.DB.batch(stmts);
    const q = { send: async () => {}, sendBatch: async () => {} };
    const codes: number[] = [];
    for (let i = 0; i < 22; i++) {
      codes.push(
        (
          await withEnv(
            `${BASE}/deliveries/dl_r${i}/replay`,
            { WEBHOOKS: q as never },
            { method: "POST", headers: { cookie: dev.cookie } },
          )
        ).status,
      );
    }
    expect(codes.filter((c) => c === 200)).toHaveLength(20);
    expect(codes.filter((c) => c === 429)).toHaveLength(2);
  });
});

describe("event poll (SDK)", () => {
  beforeEach(async () => {
    await resetPublicApi();
    await env.DB.batch([env.DB.prepare("DELETE FROM profiles")]);
  });
  const insert = (id: string, ev: unknown) =>
    env.DB.prepare(
      "INSERT INTO chain_events (id, type, occurred_at, pool, envelope) VALUES (?, ?, ?, ?, ?)",
    ).bind(id, (ev as { type: string }).type, "2026-12-06T12:00:00.000Z", POOL, JSON.stringify(ev));

  it("returns the current cursor without a cursor, then everything after it, privacy-checked", async () => {
    const dev = await publicDeveloper();
    const { key } = await makeKey(dev.cookie);
    const hidden = randomAddress();
    await setProfile(hidden, { hidden: true, handle: "ghost" });
    const ticket = randomAddress();
    const locked = chainEvent("VaultLocked", round());
    await env.DB.batch([insert(locked.id, locked)]);

    const start = (await (await pubGet("/events", key)).json()) as Json;
    expect(start.data).toEqual([]);
    const cursor = start.next as string;
    expect(Number(cursor)).toBeGreaterThan(0);

    const win = chainEvent("WinnerIdentified", { ...round(), ticket, owner: hidden, score: 5 });
    const settled = chainEvent("VaultSettled", {
      ...round(),
      resultMask: 1,
      paidScore: 5,
      winners: 1,
      share: "1",
      pot: "2",
    });
    await env.DB.batch([insert(win.id, win), insert(settled.id, settled)]);

    const res = await pubGet(`/events?after=${cursor}`, key);
    const text = await res.text();
    const j = JSON.parse(text) as Json;
    expect(j.data.map((e: Json) => e.type)).toEqual(["WinnerIdentified", "VaultSettled"]);
    expect(text).not.toContain(hidden);
    expect(text).not.toContain(ticket);
    expect(Number(j.next)).toBeGreaterThan(Number(cursor));
    // Nothing new: same cursor back, and a second ask is a 304 for the same ETag.
    const idle = await pubGet(`/events?after=${j.next}`, key);
    expect((await idle.json()) as Json).toEqual({ data: [], next: j.next });
    const etag = res.headers.get("etag") as string;
    expect((await pubGet(`/events?after=${cursor}`, key, { "if-none-match": etag })).status).toBe(
      304,
    );
  });

  it("filters by type but still moves the cursor over what it skipped", async () => {
    const dev = await publicDeveloper();
    const { key } = await makeKey(dev.cookie);
    const a = chainEvent("VaultLocked", round());
    const b = chainEvent("VaultOpened", { ...round(), lockTs: 1, endTs: 2 });
    await env.DB.batch([insert(a.id, a), insert(b.id, b)]);
    const j = (await (await pubGet("/events?after=0&types=VaultOpened", key)).json()) as Json;
    expect(j.data.map((e: Json) => e.type)).toEqual(["VaultOpened"]);
    expect(Number(j.next)).toBeGreaterThanOrEqual(2);
  });

  it("needs a key with the vaults:read scope, and a sandbox key gets fixtures", async () => {
    const dev = await publicDeveloper();
    expect((await pubGet("/events")).status).toBe(401);
    const narrow = await makeKey(dev.cookie, { scopes: ["profiles:read"] });
    expect((await pubGet("/events?after=0", narrow.key)).status).toBe(403);
    const test = await makeKey(dev.cookie, { kind: "test" });
    const j = (await (await pubGet("/events?after=0", test.key)).json()) as Json;
    expect(j.data.map((e: Json) => e.type)).toEqual(["VaultLocked", "VaultSettled"]);
  });
});

void deliveries;
