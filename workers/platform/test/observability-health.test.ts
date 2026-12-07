// Deep health: every simulated dependency failure turns the right component bad, and the
// overall state follows. Probes are injected, so no network is touched. Also the routes: flag
// off answers 404, the status page reads the sampler's rows, the operator view needs an admin.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/lib/env";
import { computeDeepHealth, resetDeepHealth } from "../src/observability/health";
import { crankAge, type Probes } from "../src/observability/probes";
import { resetStatusCache } from "../src/routes/health";
import { BASE } from "./helpers";
import { sessionFor } from "./leaderboards-helpers";

const NOW = 1_800_000_000_000; // ms
const secs = NOW / 1000;

const healthy = (over: Partial<Probes> = {}): Probes => ({
  kv: async () => {},
  rpc: async () => ({ ms: 120, newest: { signature: "sigNEWEST", blockTime: secs - 5 } }),
  oracle: async () => ({ age: 4, missing: false }),
  crank: async () => 20,
  realtime: async () => {},
  ...over,
});
const E = { ...env, CRANK_STATUS_URL: "https://crank.test/status" } as Env;

const statusOf = async (probes: Probes, e: Env = E) => {
  const h = await computeDeepHealth(e, probes, NOW);
  return { overall: h.status, by: Object.fromEntries(h.components.map((c) => [c.id, c.status])) };
};

beforeEach(async () => {
  resetDeepHealth();
  resetStatusCache();
  await env.DB.batch(
    [
      "rounds",
      "indexed_txs",
      "dead_letters",
      "job_runs",
      "health_samples",
      "health_daily",
      "health_alerts",
      "quota_usage",
      "sessions",
      "players",
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
  // The newest chain transaction is indexed by default.
  await env.DB.prepare(
    "INSERT INTO indexed_txs (signature, slot, block_time, ok, source) VALUES ('sigNEWEST', 1, ?, 1, 'poll')",
  )
    .bind(secs)
    .run();
});

describe("deep health", () => {
  it("everything fine is ok", async () => {
    const r = await statusOf(healthy());
    expect(r.overall).toBe("ok");
    expect(Object.values(r.by).every((s) => s === "ok")).toBe(true);
  });

  it("RPC down: overall down, indexer and oracle unknown (not blamed)", async () => {
    const r = await statusOf(
      healthy({
        rpc: async () => {
          throw new Error("503");
        },
      }),
    );
    expect(r.overall).toBe("down");
    expect(r.by.rpc).toBe("down");
    expect(r.by.indexer).toBe("unknown");
  });

  it("slow RPC is degraded", async () => {
    const r = await statusOf(healthy({ rpc: async () => ({ ms: 4000, newest: null }) }));
    expect(r.by.rpc).toBe("degraded");
    expect(r.overall).toBe("degraded");
  });

  it("stale oracle is degraded, then down", async () => {
    expect(
      (await statusOf(healthy({ oracle: async () => ({ age: 200, missing: false }) }))).by.oracle,
    ).toBe("degraded");
    const down = await statusOf(healthy({ oracle: async () => ({ age: 900, missing: false }) }));
    expect(down.by.oracle).toBe("down");
    expect(down.overall).toBe("degraded"); // players can still look; the rounds void and refund
  });

  it("oracle probe failing is unknown, a missing feed is down", async () => {
    const failed = await statusOf(healthy({ oracle: async () => Promise.reject(new Error("x")) }));
    expect(failed.by.oracle).toBe("unknown");
    const missing = await statusOf(healthy({ oracle: async () => ({ age: null, missing: true }) }));
    expect(missing.by.oracle).toBe("down");
  });

  it("indexer behind: the newest chain transaction is not in indexed_txs", async () => {
    await env.DB.prepare("DELETE FROM indexed_txs").run();
    const behind = await statusOf(
      healthy({
        rpc: async () => ({ ms: 50, newest: { signature: "sigNEW2", blockTime: secs - 120 } }),
      }),
    );
    expect(behind.by.indexer).toBe("degraded");
    const way = await statusOf(
      healthy({
        rpc: async () => ({ ms: 50, newest: { signature: "sigNEW2", blockTime: secs - 900 } }),
      }),
    );
    expect(way.by.indexer).toBe("down");
  });

  it("crank: stale is degraded, unreachable is down, unset is unknown", async () => {
    expect((await statusOf(healthy({ crank: async () => 400 }))).by.crank).toBe("degraded");
    expect(
      (await statusOf(healthy({ crank: async () => Promise.reject(new Error("x")) }))).by.crank,
    ).toBe("down");
    const unset = await statusOf(healthy({ crank: async () => null }), { ...env } as Env);
    expect(unset.by.crank).toBe("unknown");
  });

  it("cache and live rooms failing are degraded, not down", async () => {
    const r = await statusOf(
      healthy({
        kv: async () => Promise.reject(new Error("x")),
        realtime: async () => Promise.reject(new Error("x")),
      }),
    );
    expect(r.by.cache).toBe("degraded");
    expect(r.by.realtime).toBe("degraded");
    expect(r.overall).toBe("degraded");
  });

  it("D1 down: database is down and the D1-based parts are unknown", async () => {
    const broken = {
      ...env,
      CRANK_STATUS_URL: "https://crank.test/status",
      DB: {
        batch: () => Promise.reject(new Error("D1_ERROR")),
        prepare: env.DB.prepare.bind(env.DB),
      },
    } as unknown as Env;
    const r = await statusOf(healthy(), broken);
    expect(r.by.database).toBe("down");
    expect(r.by.queue).toBe("unknown");
    expect(r.overall).toBe("down");
  });

  it("a dead letter degrades the queue, a failing job degrades jobs", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO dead_letters (queue, attempts, event_ids, error, created_at) VALUES ('events', 4, '[]', 'x', ?)",
      ).bind(secs),
      env.DB.prepare(
        "INSERT INTO job_runs (name, last_run_at, consecutive_failures) VALUES ('leaderboards', ?, 3)",
      ).bind(secs),
    ]);
    const r = await statusOf(healthy());
    expect(r.by.queue).toBe("degraded");
    expect(r.by.jobs).toBe("degraded");
  });

  it("an unsettled round two minutes past its end is degraded, ten minutes is down", async () => {
    await env.DB.prepare(
      "INSERT INTO rounds (address, pool, round_id, end_ts, state, tickets) VALUES ('r1', 'p', 1, ?, 0, 3)",
    )
      .bind(secs - 200)
      .run();
    expect((await statusOf(healthy())).by.settlement).toBe("degraded");
    await env.DB.prepare("UPDATE rounds SET end_ts = ?")
      .bind(secs - 700)
      .run();
    const r = await statusOf(healthy());
    expect(r.by.settlement).toBe("down");
    expect(r.overall).toBe("down");
  });

  it("a round nobody entered does not count as overdue", async () => {
    await env.DB.prepare(
      "INSERT INTO rounds (address, pool, round_id, end_ts, state, tickets) VALUES ('r2', 'p', 2, ?, 0, 0)",
    )
      .bind(secs - 700)
      .run();
    expect((await statusOf(healthy())).by.settlement).toBe("ok");
  });
});

describe("crank status shape", () => {
  it("accepts seconds, milliseconds and ISO dates", () => {
    expect(crankAge({ lastTickAt: secs - 30 }, NOW)).toBe(30);
    expect(crankAge({ lastTickAt: NOW - 45_000 }, NOW)).toBe(45);
    expect(crankAge({ lastTickAt: new Date(NOW - 60_000).toISOString() }, NOW)).toBe(60);
    expect(crankAge({}, NOW)).toBeNull();
    expect(crankAge(null, NOW)).toBeNull();
  });
});

async function call(path: string, e: Partial<Env> = {}, init: RequestInit = {}) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${BASE}${path}`, init) as Parameters<typeof worker.fetch>[0],
    { ...env, FEATURE_STATUS: "on", ...e },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

describe("routes", () => {
  it("plain health stays on whatever the flag says", async () => {
    const res = await call("/api/v1/health", { FEATURE_STATUS: "off" });
    expect(res.status).toBe(200);
  });

  it("flag off: deep health, status and the operator view answer 404", async () => {
    for (const path of ["/api/v1/health/deep", "/api/v1/status", "/api/v1/admin/ops"]) {
      const res = await call(path, { FEATURE_STATUS: "off" });
      expect(res.status, path).toBe(404);
    }
    // And anything but "on" counts as off.
    expect((await call("/api/v1/status", { FEATURE_STATUS: "true" })).status).toBe(404);
  });

  it("deep health answers with labelled components and no secrets", async () => {
    const res = await call("/api/v1/health/deep", { RPC_URL: "http://rpc.test/?api-key=SECRET" });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("rpc.test");
    const body = JSON.parse(text) as {
      status: string;
      components: { id: string; label: string }[];
    };
    expect(body.components.map((c) => c.id)).toContain("database");
    expect(body.components.every((c) => c.label)).toBe(true);
  });

  it("status with no samples yet says unknown, not ok", async () => {
    const res = await call("/api/v1/status");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; stale: boolean; strip: unknown[] };
    expect(body.status).toBe("unknown");
    expect(body.stale).toBe(true);
    expect(body.strip).toEqual([]);
  });

  it("status reads the sampler's rows: components, 24 h strip and SLO numbers", async () => {
    const now = Math.floor(Date.now() / 1000);
    const minute = now - (now % 60);
    const comps = JSON.stringify({ database: 0, rpc: 0, oracle: 1, crank: 3 });
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO health_samples (ts, state, live, components) VALUES (?, 1, 1, ?)",
      ).bind(minute, comps),
      env.DB.prepare("INSERT INTO health_samples (ts, state) VALUES (?, 0)").bind(minute - 700),
      env.DB.prepare("INSERT INTO health_daily (day, minutes, down) VALUES (?, 1000, 5)").bind(
        new Date().toISOString().slice(0, 10),
      ),
    ]);
    const body = (await (await call("/api/v1/status")).json()) as {
      status: string;
      stale: boolean;
      components: { id: string; status: string; label: string; detail?: string }[];
      strip: { ts: number; state: number }[];
      slo: { availability30d: number; budgetUsedPct: number };
    };
    expect(body.stale).toBe(false);
    expect(body.status).toBe("degraded");
    expect(body.components.find((c) => c.id === "oracle")).toMatchObject({
      status: "degraded",
      label: "Price feeds",
    });
    expect(body.components.find((c) => c.id === "crank")?.status).toBe("unknown");
    expect(body.strip.length).toBe(2);
    expect(body.slo.availability30d).toBeCloseTo(0.995);
    expect(body.slo.budgetUsedPct).toBeCloseTo(100, 0);
  });

  it("the operator view needs a session and an admin wallet", async () => {
    expect((await call("/api/v1/admin/ops")).status).toBe(401);
    const cookie = await sessionFor("AdminWallet11111111111111111111111111111111");
    const denied = await call("/api/v1/admin/ops", {}, { headers: { cookie } });
    expect(denied.status).toBe(403);
    const ok = await call(
      "/api/v1/admin/ops",
      { ADMIN_WALLETS: "AdminWallet11111111111111111111111111111111" },
      { headers: { cookie } },
    );
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { quota: { metric: string }[]; deadLetters: unknown[] };
    expect(body.quota.length).toBe(5);
  });

  it("an admin can resolve a dead letter, once", async () => {
    const admin = "AdminWallet11111111111111111111111111111111";
    const cookie = await sessionFor(admin);
    await env.DB.prepare(
      "INSERT INTO dead_letters (id, queue, attempts, event_ids, error, created_at) VALUES (7, 'events', 4, '[\"e1\"]', 'x', 1)",
    ).run();
    const e = { ADMIN_WALLETS: admin };
    const first = await call("/api/v1/admin/ops/dead-letters/7/resolve", e, {
      method: "POST",
      headers: { cookie },
    });
    expect(await first.json()).toEqual({ ok: true, changed: 1 });
    const again = await call("/api/v1/admin/ops/dead-letters/7/resolve", e, {
      method: "POST",
      headers: { cookie },
    });
    expect(await again.json()).toEqual({ ok: true, changed: 0 });
    const bad = await call("/api/v1/admin/ops/dead-letters/abc/resolve", e, {
      method: "POST",
      headers: { cookie },
    });
    expect(bad.status).toBe(400);
  });
});
