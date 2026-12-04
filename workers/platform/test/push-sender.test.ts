// The outbox sender: sent rows go, 404/410 delete the subscription, 5xx retries with backoff
// then drops, a subscription failing 5 times is deleted, and the DO alarm drains the queue.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKOFF, drainOutbox, MAX_SUB_FAILURES, pushOutboxJob } from "../src/notifications/sender";
import { b64urlEncode } from "../src/notifications/webpush";

const NOW = 1_780_000_000;
let keysEnv: typeof env;

async function subscriptionKeys() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  return {
    p256dh: b64urlEncode(raw),
    auth: b64urlEncode(crypto.getRandomValues(new Uint8Array(16))),
  };
}

async function addSub(failCount = 0) {
  const endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`;
  const k = await subscriptionKeys();
  await env.DB.prepare(
    `INSERT INTO push_subscriptions (endpoint, wallet, p256dh, auth, created_at, fail_count)
     VALUES (?, 'w', ?, ?, ?, ?)`,
  )
    .bind(endpoint, k.p256dh, k.auth, NOW, failCount)
    .run();
  return endpoint;
}

async function queue(
  endpoint: string,
  opts: { attempts?: number; urgent?: number; nextAt?: number } = {},
) {
  await env.DB.prepare(
    `INSERT INTO push_outbox (endpoint, payload, urgent, attempts, next_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      endpoint,
      JSON.stringify({ title: "t", body: "b", url: "/play/", tag: "g" }),
      opts.urgent ?? 0,
      opts.attempts ?? 0,
      opts.nextAt ?? NOW,
      NOW,
    )
    .run();
}

function pushServer(status: number | ((url: string) => number)) {
  const seen: { url: string; headers: Headers }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    seen.push({ url, headers: new Headers(init?.headers) });
    return new Response(null, { status: typeof status === "function" ? status(url) : status });
  });
  return seen;
}

const count = async (table: string) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n ?? 0;

beforeEach(async () => {
  await env.DB.exec("DELETE FROM push_outbox; DELETE FROM push_subscriptions;");
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
  ])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  const pub = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  keysEnv = {
    ...env,
    FEATURE_PUSH: "on",
    VAPID_PUBLIC_KEY: b64urlEncode(pub),
    VAPID_PRIVATE_KEY: jwk.d as string,
  };
});
afterEach(() => vi.restoreAllMocks());

describe("drainOutbox", () => {
  it("sends without redirects, with a timeout, and the Topic is a hash of the tag", async () => {
    const ep = await addSub();
    await queue(ep);
    const inits: (RequestInit | undefined)[] = [];
    const seen = pushServer(201);
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      inits.push(init);
      seen.push({ url: String(input), headers: new Headers(init?.headers) });
      return new Response(null, { status: 201 });
    });
    await drainOutbox(keysEnv, NOW, 5);
    expect(inits[0]?.redirect).toBe("manual");
    expect(inits[0]?.signal).toBeInstanceOf(AbortSignal);
    const topic = seen[0]?.headers.get("topic") ?? "";
    expect(topic).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(topic).not.toBe("g"); // the payload's tag, hashed
  });

  it("treats a redirect from a push service as a rejected push, not something to follow", async () => {
    const ep = await addSub();
    await queue(ep);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "https://evil.example/" } }),
    );
    const r = await drainOutbox(keysEnv, NOW, 5);
    expect(r.dropped).toBe(1);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("deletes a subscription whose endpoint isn't a known push service without sending", async () => {
    const ep = await addSub();
    await env.DB.prepare("UPDATE push_subscriptions SET endpoint = ? WHERE endpoint = ?")
      .bind("https://internal.example/x", ep)
      .run();
    await queue("https://internal.example/x");
    const seen = pushServer(201);
    const r = await drainOutbox(keysEnv, NOW, 5);
    expect(seen).toHaveLength(0);
    expect(r.gone).toBe(1);
    expect(await count("push_subscriptions")).toBe(0);
  });

  it("does not send at all when VAPID_SUBJECT is missing (no made-up identity)", async () => {
    const ep = await addSub();
    await queue(ep);
    const seen = pushServer(201);
    const r = await drainOutbox({ ...keysEnv, VAPID_SUBJECT: undefined } as typeof env, NOW, 5);
    expect(seen).toHaveLength(0);
    expect(r.sent).toBe(0);
    expect(await count("push_outbox")).toBe(1);
  });

  it("sends with VAPID and aes128gcm headers and clears the row", async () => {
    const ep = await addSub();
    await queue(ep, { urgent: 1 });
    const seen = pushServer(201);
    const r = await drainOutbox(keysEnv, NOW, 10);
    expect(r.sent).toBe(1);
    expect(seen[0]?.headers.get("content-encoding")).toBe("aes128gcm");
    expect(seen[0]?.headers.get("authorization")).toMatch(/^vapid t=.+, k=.+/);
    expect(seen[0]?.headers.get("urgency")).toBe("high");
    expect(Number(seen[0]?.headers.get("ttl"))).toBeGreaterThan(0);
    expect(await count("push_outbox")).toBe(0);
    const sub = await env.DB.prepare("SELECT last_ok_at FROM push_subscriptions WHERE endpoint = ?")
      .bind(ep)
      .first<{ last_ok_at: number }>();
    expect(sub?.last_ok_at).toBe(NOW);
  });

  it("a gone subscription (404/410) is deleted with its queued pushes", async () => {
    const ep = await addSub();
    await queue(ep);
    await queue(ep, { nextAt: NOW + 999 });
    pushServer(410);
    const r = await drainOutbox(keysEnv, NOW, 10);
    expect(r.gone).toBe(1);
    expect(await count("push_subscriptions")).toBe(0);
    expect(await count("push_outbox")).toBe(0);
  });

  it("5xx retries after 1, 5 and 30 minutes, then drops", async () => {
    const ep = await addSub();
    await queue(ep);
    pushServer(503);
    let t = NOW;
    for (const wait of BACKOFF) {
      expect((await drainOutbox(keysEnv, t, 10)).retried).toBe(1);
      const row = await env.DB.prepare("SELECT next_at FROM push_outbox").first<{
        next_at: number;
      }>();
      expect(row?.next_at).toBe(t + wait);
      expect((await drainOutbox(keysEnv, t + wait - 1, 10)).retried).toBe(0); // not due yet
      t += wait;
    }
    expect((await drainOutbox(keysEnv, t, 10)).dropped).toBe(1);
    expect(await count("push_outbox")).toBe(0);
    expect(await count("push_subscriptions")).toBe(1); // one dropped push isn't 5 failures
  });

  it("deletes a subscription after 5 failed pushes in a row", async () => {
    const ep = await addSub(MAX_SUB_FAILURES - 1);
    await queue(ep, { attempts: BACKOFF.length });
    pushServer(500);
    await drainOutbox(keysEnv, NOW, 10);
    expect(await count("push_subscriptions")).toBe(0);
  });

  it("sends urgent pushes first and reports more work", async () => {
    const a = await addSub();
    const b = await addSub();
    await queue(a, { nextAt: NOW - 100 });
    await queue(b, { urgent: 1 });
    const seen = pushServer(201);
    const r = await drainOutbox(keysEnv, NOW, 1);
    expect(seen[0]?.url).toBe(b);
    expect(r.more).toBe(true);
  });

  it("does nothing without VAPID keys", async () => {
    await queue(await addSub());
    const seen = pushServer(201);
    expect((await drainOutbox({ ...env, VAPID_PRIVATE_KEY: undefined }, NOW, 10)).sent).toBe(0);
    expect(seen).toHaveLength(0);
  });
});

describe("PushSender and the cron fallback", () => {
  const sender = () => env.PUSH_SENDER.get(env.PUSH_SENDER.idFromName("push"));

  it("the alarm drains due pushes", async () => {
    await queue(await addSub(), { nextAt: Math.floor(Date.now() / 1000) - 1 });
    const seen = pushServer(201);
    await runInDurableObject(sender(), async (instance) => {
      // The Durable Object reads its own env: give it the flags and keys this test made.
      (instance as unknown as { env: typeof env }).env = keysEnv;
      await instance.alarm?.();
    });
    expect(seen).toHaveLength(1);
    expect(await count("push_outbox")).toBe(0);
  });

  it("kill switch: with the flags off the alarm sends nothing, clears the queue and sets no alarm", async () => {
    await queue(await addSub(), { nextAt: Math.floor(Date.now() / 1000) - 1 });
    await queue(await addSub(), { nextAt: Math.floor(Date.now() / 1000) + 600 });
    const seen = pushServer(201);
    const stub = sender();
    await stub.kick(Math.floor(Date.now() / 1000) + 3600);
    await runInDurableObject(stub, async (instance, state) => {
      (instance as unknown as { env: typeof env }).env = { ...keysEnv, FEATURE_PUSH: "off" };
      await state.storage.deleteAlarm(); // as when the runtime fires it
      await instance.alarm?.();
      expect(await state.storage.getAlarm()).toBeNull();
    });
    expect(seen).toHaveLength(0);
    expect(await count("push_outbox")).toBe(0);
  });

  it("drainOutbox and the cron fallback also stop when either flag is not 'on'", async () => {
    await queue(await addSub(), { nextAt: NOW - 600 });
    const seen = pushServer(201);
    for (const flags of [
      { FEATURE_PUSH: "off" },
      { FEATURE_PUSH: undefined },
      { FEATURE_NOTIFICATIONS: "off" },
      { FEATURE_NOTIFICATIONS: undefined },
    ]) {
      const off = { ...keysEnv, ...flags } as typeof env;
      expect((await drainOutbox(off, NOW, 5)).sent).toBe(0);
      await pushOutboxJob(off, NOW);
    }
    expect(seen).toHaveLength(0);
    expect(await count("push_outbox")).toBe(1);
  });

  it("cron drains only overdue rows, a couple at a time", async () => {
    const ep = await addSub();
    for (let i = 0; i < 4; i++) await queue(ep, { nextAt: NOW - 300 });
    pushServer(201);
    await pushOutboxJob(keysEnv, NOW);
    expect(await count("push_outbox")).toBe(2);
    await env.DB.exec("DELETE FROM push_outbox");
    await queue(ep, { nextAt: NOW - 30 }); // due but not overdue: the DO has it
    await pushOutboxJob(keysEnv, NOW);
    expect(await count("push_outbox")).toBe(1);
    // The first run woke the DO; let its alarm finish while fetch is still mocked.
    await runDurableObjectAlarm(sender());
  });
});
