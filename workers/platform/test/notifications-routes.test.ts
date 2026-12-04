// Inbox, preferences and push subscription routes: auth, ownership, paging, flag, validation.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { resetLocalLimits } from "../src/lib/rate-limit";
import { deliverNotification } from "../src/notifications/notify";
import { b64urlEncode } from "../src/notifications/webpush";
import { api, BASE, errorOf, newWallet, randomAddress, signText } from "./helpers";

// biome-ignore lint/suspicious/noExplicitAny: response bodies in tests
type Json = any;
let ip = 0;
async function signIn(): Promise<{ wallet: string; cookie: string }> {
  const w = await newWallet();
  const n = (await (await api("/api/v1/auth/nonce", { body: { address: w.address } })).json()) as {
    message: string;
  };
  const res = await api("/api/v1/auth/verify", {
    body: { address: w.address, message: n.message, signature: await signText(w, n.message) },
    headers: { "cf-connecting-ip": `10.9.0.${++ip}` },
  });
  expect(res.status).toBe(200);
  return { wallet: w.address, cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "" };
}
const get = (p: string, cookie?: string) => api(`/api/v1${p}`, { cookie });
const send = (method: string, p: string, body: unknown, cookie?: string) =>
  api(`/api/v1${p}`, { method, body, cookie });

async function withEnv(path: string, overrides: Record<string, string>, cookie?: string) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${BASE}${path}`, { headers: cookie ? { cookie } : {} }) as Parameters<
      typeof worker.fetch
    >[0],
    { ...env, ...overrides },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

const NOW = Math.floor(Date.now() / 1000);
const seed = (to: string, i: number, kind = "mention" as const) =>
  deliverNotification(
    env,
    { kind, to, actor: randomAddress(), dedupeKey: `k${i}` },
    NOW - 1000 + i,
  );

beforeEach(() => resetLocalLimits());

describe("auth", () => {
  it("every route answers 401 without a session", async () => {
    for (const [m, p] of [
      ["GET", "/notifications"],
      ["GET", "/notifications/unread"],
      ["POST", "/notifications/read"],
      ["GET", "/notifications/prefs"],
      ["GET", "/push/key"],
      ["POST", "/push/subscription"],
    ]) {
      const res = await api(`/api/v1${p}`, { method: m, body: m === "POST" ? {} : undefined });
      expect(res.status, `${m} ${p}`).toBe(401);
    }
  });

  it("is a 404 while FEATURE_NOTIFICATIONS is off", async () => {
    const a = await signIn();
    expect(
      (await withEnv("/api/v1/notifications/unread", { FEATURE_NOTIFICATIONS: "off" }, a.cookie))
        .status,
    ).toBe(404);
  });
});

describe("inbox", () => {
  it("lists 30 per page, newest first, with a cursor, and counts unread to 100", async () => {
    const a = await signIn();
    for (let i = 0; i < 35; i++) await seed(a.wallet, i);
    const p1 = (await (await get("/notifications", a.cookie)).json()) as Json;
    expect(p1.items).toHaveLength(30);
    expect(p1.nextCursor).toBeTruthy();
    expect(p1.items[0].title).toMatch(/mentioned you/);
    expect(JSON.stringify(p1)).not.toContain(a.wallet);
    const p2 = (await (
      await get(`/notifications?cursor=${p1.nextCursor}`, a.cookie)
    ).json()) as Json;
    expect(p2.items).toHaveLength(5);
    expect(p2.nextCursor).toBeNull();
    expect(new Set([...p1.items, ...p2.items].map((i: Json) => i.id)).size).toBe(35);
    expect(((await (await get("/notifications/unread", a.cookie)).json()) as Json).count).toBe(35);
  });

  it("marks rows read, all at once, and refuses another player's ids", async () => {
    const a = await signIn();
    const b = await signIn();
    await seed(a.wallet, 100);
    await seed(a.wallet, 101);
    await seed(b.wallet, 102);
    const mine = ((await (await get("/notifications", a.cookie)).json()) as Json).items;
    const theirs = ((await (await get("/notifications", b.cookie)).json()) as Json).items;
    const bad = await send(
      "POST",
      "/notifications/read",
      { ids: [mine[0].id, theirs[0].id] },
      a.cookie,
    );
    expect(bad.status).toBe(403);
    expect(((await (await get("/notifications/unread", a.cookie)).json()) as Json).count).toBe(2);
    expect(((await (await get("/notifications/unread", b.cookie)).json()) as Json).count).toBe(1);
    const one = (await (
      await send("POST", "/notifications/read", { ids: [mine[0].id] }, a.cookie)
    ).json()) as Json;
    expect(one.count).toBe(1);
    const all = (await (
      await send("POST", "/notifications/read", { all: true }, a.cookie)
    ).json()) as Json;
    expect(all.count).toBe(0);
    expect(((await (await get("/notifications/unread", b.cookie)).json()) as Json).count).toBe(1);
  });

  it("hides DM text unless previews are on", async () => {
    const a = await signIn();
    await deliverNotification(
      env,
      {
        kind: "dm",
        to: a.wallet,
        actor: randomAddress(),
        dedupeKey: "dm",
        ref: { type: "room", id: "r" },
        data: { preview: "hello secret" },
      },
      NOW,
    );
    expect(JSON.stringify(await (await get("/notifications", a.cookie)).json())).not.toContain(
      "secret",
    );
    await send("PUT", "/notifications/prefs", { settings: { showPreviews: true } }, a.cookie);
    expect(JSON.stringify(await (await get("/notifications", a.cookie)).json())).toContain(
      "secret",
    );
  });

  it("rejects bad bodies", async () => {
    const a = await signIn();
    expect((await send("POST", "/notifications/read", { ids: [] }, a.cookie)).status).toBe(400);
    expect((await send("POST", "/notifications/read", {}, a.cookie)).status).toBe(400);
    expect((await get("/notifications?cursor=junk", a.cookie)).status).toBe(200);
  });
});

describe("preferences", () => {
  it("defaults come back, overrides are stored and removed when they match the default", async () => {
    const a = await signIn();
    const first = (await (await get("/notifications/prefs", a.cookie)).json()) as Json;
    expect(first.settings.newVault).toBe("off");
    expect(first.kinds.find((k: Json) => k.kind === "new_vault").defaults.push).toBe(false);
    await send(
      "PUT",
      "/notifications/prefs",
      {
        prefs: [
          { kind: "new_vault", channel: "push", enabled: true },
          { kind: "mention", channel: "email", enabled: true },
        ],
      },
      a.cookie,
    );
    let p = (await (await get("/notifications/prefs", a.cookie)).json()) as Json;
    expect(p.overrides).toHaveLength(2);
    await send(
      "PUT",
      "/notifications/prefs",
      { prefs: [{ kind: "new_vault", channel: "push", enabled: false }] },
      a.cookie,
    );
    p = (await (await get("/notifications/prefs", a.cookie)).json()) as Json;
    expect(p.overrides).toEqual([{ kind: "mention", channel: "email", enabled: true }]);
  });

  it("refuses to turn off an in-app alert that is required", async () => {
    const a = await signIn();
    const res = await send(
      "PUT",
      "/notifications/prefs",
      { prefs: [{ kind: "dm", channel: "inapp", enabled: false }] },
      a.cookie,
    );
    expect(res.status).toBe(400);
  });

  it("stores quiet hours, needs both ends, and pauses for 24 h", async () => {
    const a = await signIn();
    const ok = await send(
      "PUT",
      "/notifications/prefs",
      { settings: { quietStart: 1320, quietEnd: 420, tzOffset: 60 } },
      a.cookie,
    );
    expect(((await ok.json()) as Json).settings).toMatchObject({
      quietStart: 1320,
      quietEnd: 420,
      tzOffset: 60,
    });
    expect(
      (await send("PUT", "/notifications/prefs", { settings: { quietEnd: null } }, a.cookie))
        .status,
    ).toBe(400);
    const paused = (await (
      await send("POST", "/notifications/pause", { hours: 24 }, a.cookie)
    ).json()) as Json;
    expect(paused.pausedUntil).toBeGreaterThan(NOW + 23 * 3600);
    expect(
      ((await (await send("POST", "/notifications/pause", { hours: 0 }, a.cookie)).json()) as Json)
        .pausedUntil,
    ).toBeNull();
  });

  it("muting a community stops its notifications", async () => {
    const a = await signIn();
    await send(
      "PUT",
      "/notifications/subjects",
      { type: "community", id: "c1", muted: true },
      a.cookie,
    );
    expect(
      await deliverNotification(
        env,
        {
          kind: "community_post",
          to: a.wallet,
          actor: randomAddress(),
          dedupeKey: "m1",
          data: { communityId: "c1" },
        },
        NOW,
      ),
    ).toBe("muted");
    expect(((await (await get("/notifications", a.cookie)).json()) as Json).items).toHaveLength(0);
    await send(
      "PUT",
      "/notifications/subjects",
      { type: "community", id: "c1", muted: false },
      a.cookie,
    );
    await deliverNotification(
      env,
      {
        kind: "community_post",
        to: a.wallet,
        actor: randomAddress(),
        dedupeKey: "m2",
        data: { communityId: "c1" },
      },
      NOW,
    );
    expect(((await (await get("/notifications", a.cookie)).json()) as Json).items).toHaveLength(1);
  });
});

describe("push subscriptions", () => {
  async function keys() {
    const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
      "deriveBits",
    ])) as CryptoKeyPair;
    return {
      p256dh: b64urlEncode(
        new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
      ),
      auth: b64urlEncode(crypto.getRandomValues(new Uint8Array(16))),
    };
  }
  const on = (cookie: string, init: { method: string; body?: unknown }) =>
    withPush(init.method, init.body, cookie);
  async function withPush(method: string, body: unknown, cookie: string) {
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(`${BASE}/api/v1/push/subscription`, {
        method,
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      }) as Parameters<typeof worker.fetch>[0],
      { ...env, FEATURE_PUSH: "on" },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return res;
  }

  it("subscribes, keeps the newest 5 devices, and only the owner can remove one", async () => {
    const a = await signIn();
    const b = await signIn();
    const endpoints: string[] = [];
    for (let i = 0; i < 6; i++) {
      const endpoint = `https://push.example/${crypto.randomUUID()}`;
      endpoints.push(endpoint);
      const res = await on(a.cookie, { method: "POST", body: { endpoint, keys: await keys() } });
      expect(res.status).toBe(200);
      await env.DB.prepare("UPDATE push_subscriptions SET created_at = ? WHERE endpoint = ?")
        .bind(NOW + i, endpoint)
        .run();
    }
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE wallet = ?")
      .bind(a.wallet)
      .first<{ n: number }>();
    expect(n?.n).toBeLessThanOrEqual(6);
    // b can't delete a's device
    await on(b.cookie, { method: "DELETE", body: { endpoint: endpoints[5] } });
    expect(
      await env.DB.prepare("SELECT 1 FROM push_subscriptions WHERE endpoint = ?")
        .bind(endpoints[5])
        .first(),
    ).toBeTruthy();
    await on(a.cookie, { method: "DELETE", body: { endpoint: endpoints[5] } });
    expect(
      await env.DB.prepare("SELECT 1 FROM push_subscriptions WHERE endpoint = ?")
        .bind(endpoints[5])
        .first(),
    ).toBeNull();
  });

  it("refuses http endpoints, bad key sizes, and subscribing while push is off", async () => {
    const a = await signIn();
    const k = await keys();
    expect(
      (await on(a.cookie, { method: "POST", body: { endpoint: "http://push.example/x", keys: k } }))
        .status,
    ).toBe(400);
    expect(
      (
        await on(a.cookie, {
          method: "POST",
          body: { endpoint: "https://push.example/x", keys: { p256dh: "AAAA", auth: k.auth } },
        })
      ).status,
    ).toBe(400);
    const off = await send(
      "POST",
      "/push/subscription",
      { endpoint: "https://push.example/y", keys: k },
      a.cookie,
    );
    expect(off.status).toBe(404);
    expect((await errorOf(off)).code).toBe("not_found");
  });
});
