// Public API foundation, review fixes: rotation cannot get around the key caps or the daily cap,
// a rotated key keeps its tier, the usage job respects the cron D1 budget, and keyed answers are
// never cached by a shared cache.
import { env } from "cloudflare:test";
import { MAX_KEYS_PER_DEVELOPER, TIER_LIMITS } from "@safecrack/shared/public-api";
import { beforeEach, describe, expect, it } from "vitest";
import { type CronBudget, CronBudgetExceeded } from "../src/lib/cron-budget";
import { takeLimit } from "../src/lib/rate-limit";
import { apiUsageJob } from "../src/public/job";
import { ipKey } from "../src/public/auth";
import { createKey } from "../src/public/store";
import { ApiMeter, dayOf, meter } from "../src/public/meter";
import { api } from "./helpers";
import { developerWith, type Json, makeKey, pubGet, resetPublicApi } from "./public-helpers";

beforeEach(resetPublicApi);

const rotate = (cookie: string, id: string) =>
  api(`/api/v1/developer/keys/${id}/rotate`, { body: { graceHours: 24 }, cookie });

const validKeys = async (wallet: string) =>
  (
    await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM api_keys WHERE developer = ? AND (revoked_at IS NULL OR revoked_at > ?)",
    )
      .bind(wallet, Math.floor(Date.now() / 1000))
      .first<{ n: number }>()
  )?.n;

describe("rotation and the caps", () => {
  it("rotating again and again cannot pile up valid keys", async () => {
    const dev = await developerWith();
    let current = (await makeKey(dev.cookie)).apiKey.id as string;
    let rotated = 0;
    for (let i = 0; i < 10; i++) {
      const res = await rotate(dev.cookie, current);
      if (res.status !== 201) {
        expect(res.status).toBe(409);
        break;
      }
      rotated++;
      current = ((await res.json()) as Json).apiKey.id;
    }
    // The old keys in their grace period count: it stops at the cap, never at 10.
    expect(rotated).toBe(MAX_KEYS_PER_DEVELOPER);
    expect(await validKeys(dev.wallet)).toBeLessThanOrEqual(MAX_KEYS_PER_DEVELOPER + 1);
    // The refused rotation left the key it was replacing working.
    const row = await env.DB.prepare("SELECT revoked_at FROM api_keys WHERE id = ?")
      .bind(current)
      .first<{ revoked_at: number | null }>();
    expect(row?.revoked_at).toBeNull();
  });

  it("a rotated partner key stays a partner key", async () => {
    const dev = await developerWith();
    const old = await makeKey(dev.cookie);
    await env.DB.prepare("UPDATE api_keys SET tier = 'partner' WHERE id = ?")
      .bind(old.apiKey.id)
      .run();
    const res = await rotate(dev.cookie, old.apiKey.id);
    expect(res.status).toBe(201);
    const fresh = (await res.json()) as Json;
    expect(fresh.apiKey.tier).toBe("partner");
    const health = await pubGet("/health", fresh.key);
    expect(health.headers.get("ratelimit-limit")).toBe(String(TIER_LIMITS.partner.perMinute));
  });

  it("one developer's keys share one daily cap", async () => {
    const dev = await developerWith();
    const a = await makeKey(dev.cookie);
    const b = await makeKey(dev.cookie);
    await takeLimit(
      env,
      `apikey:day:${dev.wallet}:free:${dayOf(Date.now())}`,
      TIER_LIMITS.free.perDay,
      TIER_LIMITS.free.perDay,
      86_400,
    );
    expect((await pubGet("/health", a.key)).status).toBe(429);
    meter.reset();
    expect((await pubGet("/health", b.key)).status).toBe(429);
  });

  it("a refused key does not spend the sign-up budget", async () => {
    const dev = await developerWith();
    for (let i = 0; i < MAX_KEYS_PER_DEVELOPER; i++) await makeKey(dev.cookie);
    let spent = 0;
    const budget = async () => {
      spent++;
    };
    await expect(
      createKey(
        env,
        dev.wallet,
        { name: "x", kind: "live" },
        Math.floor(Date.now() / 1000),
        budget,
      ),
    ).rejects.toThrow();
    expect(spent).toBe(0);
    await createKey(
      env,
      dev.wallet,
      { name: "t", kind: "test" },
      Math.floor(Date.now() / 1000),
      budget,
    );
    expect(spent).toBe(1);
  });
});

describe("metering limits", () => {
  it("keeps running when the per-minute table fills up", () => {
    const m = new ApiMeter();
    const t = Date.now();
    for (let i = 0; i < 9_999; i++) m.checkMinute(`ip:${i}`, 5, t);
    for (let i = 0; i < 6; i++) m.checkMinute("ip:busy", 5, t); // 6th call is over the limit
    // The table is full: a new caller still gets a window, and the busy one keeps its count.
    expect(m.checkMinute("ip:late", 5, t + 1).ok).toBe(true);
    expect(m.checkMinute("ip:busy", 5, t + 2).ok).toBe(false);
    // Once windows have ended, a full table is emptied of them.
    for (let i = 10_000; i < 10_010; i++)
      expect(m.checkMinute(`ip:${i}`, 5, t + 61_000).ok).toBe(true);
  });

  it("keys a whole IPv6 /64 as one caller", () => {
    expect(ipKey("203.0.113.9")).toBe("203.0.113.9");
    expect(ipKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe(ipKey("2001:db8:1:2::1"));
    expect(ipKey("2001:db8:1:3::1")).not.toBe(ipKey("2001:db8:1:2::1"));
  });

  it("a flush that fails is retried without spending the write budget twice", async () => {
    const m = new ApiMeter();
    m.record("key_a", "vaults", 200);
    const broken = {
      ...env,
      DB: {
        ...env.DB,
        batch: () => Promise.reject(new Error("d1 down")),
        prepare: env.DB.prepare.bind(env.DB),
      },
    } as unknown as typeof env;
    expect(await m.flush(broken)).toBe(0);
    const used = async () =>
      (await takeLimit(env, "budget:public-usage-writes", 0, 20_000, 86_400)).granted;
    const afterFail = await used();
    expect(await m.flush(env)).toBe(1);
    expect(await used()).toBe(afterFail);
    expect(m.pending()).toBe(0);
  });
});

describe("the usage job", () => {
  const withBudget = (require: (n: number) => void) =>
    ({ d1: { require } }) as unknown as CronBudget;

  it("runs every 5 minutes and checks the cron D1 budget before it spends anything", async () => {
    expect(apiUsageJob.due?.(0)).toBe(true);
    expect(apiUsageJob.due?.(5)).toBe(true);
    expect(apiUsageJob.due?.(3)).toBe(false);
    meter.record("key_job", "vaults", 200);
    const tick = Date.UTC(2026, 11, 1, 12, 0);
    let asked = 0;
    await apiUsageJob.run(
      env,
      {} as ExecutionContext,
      tick,
      withBudget((n) => (asked = n)),
    );
    expect(asked).toBe(2); // the flush and the hourly prune
    expect(meter.pending()).toBe(0);
  });

  it("leaves the counters alone when the budget is short", async () => {
    meter.record("key_job", "vaults", 200);
    const tick = Date.UTC(2026, 11, 1, 12, 5);
    const short = withBudget(() => {
      throw new CronBudgetExceeded("D1");
    });
    await expect(apiUsageJob.run(env, {} as ExecutionContext, tick, short)).rejects.toThrow(
      CronBudgetExceeded,
    );
    expect(meter.pending()).toBe(1);
  });
});

describe("caching of keyed answers", () => {
  it("never lets a shared cache hold a keyed answer, and varies on the key headers", async () => {
    const dev = await developerWith();
    const { key } = await makeKey(dev.cookie);
    const res = await pubGet("/health", key);
    expect(res.headers.get("vary")?.toLowerCase()).toContain("authorization");
    expect(res.headers.get("vary")?.toLowerCase()).toContain("x-api-key");
    expect(res.headers.get("cache-control") ?? "private").toContain("private");
  });
});
