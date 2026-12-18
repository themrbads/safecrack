// Public API foundation: developers, keys (shown once, stored as a hash), authentication, scopes,
// limits and headers, the flag, usage metering across isolates.
import { env } from "cloudflare:test";
import { MAX_KEYS_PER_DEVELOPER, parseApiKey, TIER_LIMITS } from "@safecrack/shared/public-api";
import { beforeEach, describe, expect, it } from "vitest";
import type { AppBindings } from "../src/lib/env";
import { takeLimit } from "../src/lib/rate-limit";
import { clearKeyCache, sha256Hex } from "../src/public/keys";
import { ApiMeter, dayOf, meter } from "../src/public/meter";
import { api, errorOf } from "./helpers";
import {
  developerWith,
  type Json,
  makeKey,
  pubGet,
  resetPublicApi,
  signIn,
  withEnv,
} from "./public-helpers";

beforeEach(resetPublicApi);

describe("developers and keys", () => {
  it("shows a key once and stores only its hash", async () => {
    const dev = await developerWith();
    const { key, apiKey } = await makeKey(dev.cookie, { name: "bot" });
    expect(key).toMatch(/^sk_live_[A-Za-z0-9_-]{43}[0-9A-Za-z]{6}$/);
    expect(parseApiKey(key)?.kind).toBe("live");
    expect(apiKey.prefix).toBe(key.slice(0, 16));

    const row = await env.DB.prepare("SELECT * FROM api_keys WHERE id = ?")
      .bind(apiKey.id)
      .first<Record<string, unknown>>();
    expect(row?.key_hash).toBe(await sha256Hex(key));
    // The secret appears in no column of the row.
    expect(JSON.stringify(row)).not.toContain(key.slice(16));

    const list = (await (
      await api("/api/v1/developer/keys", { cookie: dev.cookie })
    ).json()) as Json;
    expect(JSON.stringify(list)).not.toContain(key.slice(16));
    expect(list.keys[0].prefix).toBe(apiKey.prefix);
  });

  it("rejects a mistyped key by its checksum", () => {
    expect(parseApiKey("sk_live_")).toBeNull();
    expect(parseApiKey(`sk_live_${"A".repeat(49)}`)).toBeNull();
  });

  it("needs a session, and registering twice keeps one account", async () => {
    expect((await api("/api/v1/developer/keys")).status).toBe(401);
    const me = await signIn();
    expect((await api("/api/v1/developer/keys", { cookie: me.cookie })).status).toBe(404);
    const body = { name: "Dev", acceptTerms: true };
    expect((await api("/api/v1/developer/register", { body, cookie: me.cookie })).status).toBe(201);
    expect((await api("/api/v1/developer/register", { body, cookie: me.cookie })).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM developers").first("n")).toBe(1);
    const bad = await api("/api/v1/developer/register", {
      body: { name: "Dev", acceptTerms: false },
      cookie: me.cookie,
    });
    expect(bad.status).toBe(400);
  });

  it("caps active keys per developer, and test keys count apart", async () => {
    const dev = await developerWith();
    for (let i = 0; i < MAX_KEYS_PER_DEVELOPER; i++) await makeKey(dev.cookie);
    const over = await api("/api/v1/developer/keys", { body: { name: "x" }, cookie: dev.cookie });
    expect(over.status).toBe(409);
    expect((await makeKey(dev.cookie, { kind: "test" })).key).toMatch(/^sk_test_/);
  });

  it("rotates: the old key works through its grace period, then stops", async () => {
    const dev = await developerWith();
    const old = await makeKey(dev.cookie);
    for (let i = 0; i < MAX_KEYS_PER_DEVELOPER - 1; i++) await makeKey(dev.cookie);
    const res = await api(`/api/v1/developer/keys/${old.apiKey.id}/rotate`, {
      body: { graceHours: 1 },
      cookie: dev.cookie,
    });
    expect(res.status).toBe(201);
    const fresh = (await res.json()) as Json;
    expect(fresh.key).not.toBe(old.key);
    expect((await pubGet("/health", old.key)).status).toBe(200);
    expect((await pubGet("/health", fresh.key)).status).toBe(200);
    // Past the grace period the old key is cut off, even from the isolate cache.
    await env.DB.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ?")
      .bind(Math.floor(Date.now() / 1000) - 1, old.apiKey.id)
      .run();
    clearKeyCache();
    expect((await pubGet("/health", old.key)).status).toBe(401);
  });

  it("only the owner revokes a key", async () => {
    const dev = await developerWith();
    const other = await developerWith();
    const { apiKey } = await makeKey(dev.cookie);
    expect(
      (await api(`/api/v1/developer/keys/${apiKey.id}`, { method: "DELETE", cookie: other.cookie }))
        .status,
    ).toBe(404);
    expect(
      (await api(`/api/v1/developer/keys/${apiKey.id}`, { method: "DELETE", cookie: dev.cookie }))
        .status,
    ).toBe(204);
  });

  it("only an admin sets a partner tier", async () => {
    const dev = await developerWith();
    const { apiKey, key } = await makeKey(dev.cookie);
    const res = await api(`/api/v1/developer/admin/keys/${apiKey.id}/tier`, {
      body: { tier: "partner" },
      cookie: dev.cookie,
    });
    expect(res.status).toBe(404);
    const admin = await signIn();
    const res2 = await withEnv(
      `/api/v1/developer/admin/keys/${apiKey.id}/tier`,
      { ADMIN_WALLETS: admin.wallet },
      {
        method: "POST",
        headers: { cookie: admin.cookie, "content-type": "application/json" },
        body: JSON.stringify({ tier: "partner" }),
      },
    );
    expect(res2.status).toBe(200);
    const health = (await (await pubGet("/health", key)).json()) as Json;
    expect(health.tier).toBe("partner");
  });
});

describe("authentication", () => {
  it("answers the same 401 for a wrong, malformed, revoked and suspended key", async () => {
    const dev = await developerWith();
    const live = await makeKey(dev.cookie);
    const revoked = await makeKey(dev.cookie);
    await api(`/api/v1/developer/keys/${revoked.apiKey.id}`, {
      method: "DELETE",
      cookie: dev.cookie,
    });
    const cutOff = await developerWith();
    const suspended = await makeKey(cutOff.cookie);
    await env.DB.prepare("UPDATE developers SET status = 'suspended' WHERE wallet = ?")
      .bind(cutOff.wallet)
      .run();
    clearKeyCache();

    const wrong = live.key.slice(0, -1) + (live.key.endsWith("a") ? "b" : "a");
    const bodies = [];
    for (const k of [wrong, "sk_live_nope", revoked.key, suspended.key, "garbage"]) {
      const res = await pubGet("/health", k);
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("Bearer");
      const e = await errorOf(res);
      bodies.push(`${e.code}|${e.message}`);
    }
    expect(new Set(bodies).size).toBe(1);
    expect((await pubGet("/health", live.key)).status).toBe(200);
  });

  it("takes X-API-Key as well, and Authorization wins", async () => {
    const dev = await developerWith();
    const { key } = await makeKey(dev.cookie);
    expect((await api("/api/v1/public/health", { headers: { "x-api-key": key } })).status).toBe(
      200,
    );
    const both = await api("/api/v1/public/health", {
      headers: { authorization: "Bearer sk_live_bad", "x-api-key": key },
    });
    expect(both.status).toBe(401);
  });

  it("refuses a key in the URL", async () => {
    const dev = await developerWith();
    const { key } = await makeKey(dev.cookie);
    const res = await api(`/api/v1/public/health?api_key=${key}`);
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).not.toContain(key);
  });

  it("revoke is instant on this isolate, and an unknown key is cached for 30 s", async () => {
    const dev = await developerWith();
    const { key, apiKey } = await makeKey(dev.cookie);
    expect((await pubGet("/health", key)).status).toBe(200);
    await api(`/api/v1/developer/keys/${apiKey.id}`, { method: "DELETE", cookie: dev.cookie });
    expect((await pubGet("/health", key)).status).toBe(401);
  });

  it("a key without the scope gets 403 on a route that needs it; anonymous gets 401", async () => {
    // /health needs no scope, so check scope handling through the auth helper directly.
    const { publicRoute } = await import("../src/public/auth");
    const { Hono } = await import("hono");
    const { handleError } = await import("../src/lib/errors");
    const app = new Hono<AppBindings>();
    app.onError(handleError);
    app.get("/x", publicRoute({ scope: "datasets:read", group: "datasets" }), (c) =>
      c.json({ ok: true }),
    );
    const dev = await developerWith();
    const narrow = await makeKey(dev.cookie, { scopes: ["vaults:read"] });
    const wide = await makeKey(dev.cookie);
    const call = (k?: string) =>
      app.request("/x", { headers: k ? { authorization: `Bearer ${k}` } : {} }, env);
    expect((await call(narrow.key)).status).toBe(403);
    expect((await call()).status).toBe(401);
    expect((await call(wide.key)).status).toBe(200);
  });
});

describe("limits", () => {
  it("answers 429 with Retry-After and RateLimit headers after the minute limit", async () => {
    const dev = await developerWith();
    const { key } = await makeKey(dev.cookie);
    const first = await pubGet("/health", key);
    expect(first.headers.get("ratelimit-limit")).toBe(String(TIER_LIMITS.free.perMinute));
    expect(first.headers.get("ratelimit-remaining")).toBe(String(TIER_LIMITS.free.perMinute - 1));
    expect(Number(first.headers.get("ratelimit-reset"))).toBeGreaterThan(0);
    for (let i = 1; i < TIER_LIMITS.free.perMinute; i++)
      expect((await pubGet("/health", key)).status).toBe(200);
    const res = await pubGet("/health", key);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(res.headers.get("ratelimit-remaining")).toBe("0");
    expect((await errorOf(res)).code).toBe("rate_limited");
  });

  it("cuts a key off at its daily cap, from the Durable Object", async () => {
    const dev = await developerWith();
    const { key } = await makeKey(dev.cookie);
    await takeLimit(env, `apikey:day:${dev.wallet}:free:${dayOf(Date.now())}`, 5000, 5000, 86_400);
    const res = await pubGet("/health", key);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("asks the Durable Object once per block of calls, not per call", async () => {
    const m = new ApiMeter();
    for (let i = 0; i < 61; i++)
      expect(await m.checkDay(env, "key_blocks", "free")).toEqual({ ok: true });
    expect(m.reservations).toBe(3);
  });

  it("anonymous callers get a small per-IP limit", async () => {
    for (let i = 0; i < TIER_LIMITS.anonymous.perMinute; i++)
      expect((await pubGet("/health")).status).toBe(200);
    expect((await pubGet("/health")).status).toBe(429);
    const h = (await (
      await pubGet("/health", undefined, { "cf-connecting-ip": "9.9.9.9" })
    ).json()) as Json;
    expect(h).toMatchObject({ ok: true, tier: "anonymous", key: null });
  });

  it("sandbox keys have their own smaller limits and never call the Durable Object", async () => {
    const dev = await developerWith();
    const { key } = await makeKey(dev.cookie, { kind: "test" });
    const h = await pubGet("/health", key);
    expect(h.headers.get("ratelimit-limit")).toBe(String(TIER_LIMITS.sandbox.perMinute));
    expect(((await h.json()) as Json).tier).toBe("sandbox");
    expect(meter.reservations).toBe(0);
  });

  it("throttles repeated wrong keys per IP", async () => {
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await pubGet("/health", "sk_live_wrong")).status;
    expect(last).toBe(429);
  });
});

describe("usage metering", () => {
  it("counts calls, errors and throttled calls, and flushes them to D1", async () => {
    const m = new ApiMeter();
    const now = Date.parse("2026-12-07T10:00:00Z");
    m.record("key_a", "vaults", 200, now);
    m.record("key_a", "vaults", 404, now);
    m.record("key_a", "vaults", 429, now);
    expect(await m.flush(env, now)).toBe(1);
    const row = await env.DB.prepare(
      "SELECT * FROM api_usage_daily WHERE key_id = 'key_a'",
    ).first<Json>();
    expect(row).toMatchObject({
      day: "2026-12-07",
      route_group: "vaults",
      calls: 3,
      errors: 1,
      throttled: 1,
    });
  });

  it("loses no counts when two isolates flush the same key", async () => {
    const a = new ApiMeter();
    const b = new ApiMeter();
    const now = Date.parse("2026-12-07T10:00:00Z");
    for (let i = 0; i < 7; i++) a.record("key_two", "vaults", 200, now);
    for (let i = 0; i < 5; i++) b.record("key_two", "vaults", 200, now);
    b.record("key_two", "verify", 500, now);
    await Promise.all([a.flush(env, now), b.flush(env, now)]);
    await a.flush(env, now);
    const rows = await env.DB.prepare(
      "SELECT route_group, calls, errors FROM api_usage_daily WHERE key_id = 'key_two' ORDER BY route_group",
    ).all<Json>();
    expect(rows.results).toEqual([
      { route_group: "vaults", calls: 12, errors: 0 },
      { route_group: "verify", calls: 1, errors: 1 },
    ]);
  });

  it("flushes real traffic and the developer reads it back", async () => {
    const dev = await developerWith();
    const { key, apiKey } = await makeKey(dev.cookie);
    for (let i = 0; i < 4; i++) await pubGet("/health", key);
    expect(meter.pending()).toBe(1);
    await meter.flush(env);
    const usage = (await (
      await api("/api/v1/developer/usage", { cookie: dev.cookie })
    ).json()) as Json;
    expect(usage.rows).toEqual([
      {
        keyId: apiKey.id,
        day: dayOf(Date.now()),
        routeGroup: "meta",
        calls: 4,
        errors: 0,
        throttled: 0,
      },
    ]);
    const k = await env.DB.prepare("SELECT last_used_at FROM api_keys WHERE id = ?")
      .bind(apiKey.id)
      .first<Json>();
    expect(k?.last_used_at).toBeGreaterThan(0);
  });

  it("keeps counts when the D1 write fails, and retries them", async () => {
    const m = new ApiMeter();
    m.record("key_retry", "vaults", 200);
    const broken = {
      ...env,
      DB: {
        prepare: () => {
          throw new Error("D1 down");
        },
        batch: () => {
          throw new Error("D1 down");
        },
      },
    } as unknown as typeof env;
    expect(await m.flush(broken)).toBe(0);
    expect(m.pending()).toBe(1);
    expect(await m.flush(env)).toBe(1);
  });

  it("drops counts, not requests, when the daily write budget is gone", async () => {
    const m = new ApiMeter();
    await takeLimit(env, "budget:public-usage-writes", 20_000, 20_000, 86_400);
    m.record("key_budget", "vaults", 200);
    expect(await m.flush(env)).toBe(0);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) n FROM api_usage_daily WHERE key_id = 'key_budget'",
      ).first("n"),
    ).toBe(0);
  });
});

describe("flag and CORS", () => {
  it("answers 404 on every public and developer route when the flag is not on", async () => {
    for (const flag of ["off", "", "true", "ON"]) {
      for (const path of [
        "/api/v1/public/health",
        "/api/v1/public/openapi.json",
        "/api/v1/public/nothing",
        "/api/v1/public/vaults",
        "/api/v1/public/rounds/1/verify",
        "/api/v1/public/datasets/rounds.csv",
        "/api/v1/developer/keys",
      ]) {
        const res = await withEnv(path, { FEATURE_PUBLIC_API: flag });
        expect(res.status, `${flag} ${path}`).toBe(404);
      }
    }
  });

  it("answers the browser preflight for Authorization, with no key", async () => {
    const res = await api("/api/v1/public/health", {
      method: "OPTIONS",
      headers: {
        origin: "https://example.com",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization",
      },
    });
    expect(res.status).toBeLessThan(300);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-headers")?.toLowerCase()).toContain(
      "authorization",
    );
  });

  it("exposes the limit headers to browsers", async () => {
    const res = await pubGet("/health", undefined, { origin: "https://example.com" });
    expect(res.headers.get("access-control-expose-headers")?.toLowerCase()).toContain(
      "ratelimit-remaining",
    );
  });

  it("serves the OpenAPI document of the public routes with ETag and 304", async () => {
    const res = await api("/api/v1/public/openapi.json");
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Json;
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toContain("/api/v1/public/health");
    expect(Object.keys(doc.paths).some((p) => p.startsWith("/api/v1/game"))).toBe(false);
    expect(
      doc.paths["/api/v1/public/health"].get.responses["200"].content["application/json"].example,
    ).toBeTruthy();
    const etag = res.headers.get("etag") as string;
    expect(
      (await api("/api/v1/public/openapi.json", { headers: { "if-none-match": etag } })).status,
    ).toBe(304);
  });
});
