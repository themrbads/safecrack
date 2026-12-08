// Analytics rollups (workstream: analytics-data, ADR 0037): the rollup against a 20-player
// fixture, idempotency, rebuild, small cells, call caps, resume, the job, the admin API.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { ANALYTICS_OTHER, ANALYTICS_MIN_CELL } from "@safecrack/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { countAi } from "../src/analytics/ai";
import { cellDims } from "../src/analytics/cells";
import { addDays, mondayOf } from "../src/analytics/days";
import { analyticsJob } from "../src/analytics/job";
import { aiPanel, clearPanelCache } from "../src/analytics/read";
import {
  buildDailyRows,
  buildSlowRows,
  MAX_CALLS,
  analyticsStep,
  resetAnalytics,
} from "../src/analytics/rollup";
import { addRow, diffRows, type Row } from "../src/analytics/rows";
import worker from "../src/index";
import type { Env } from "../src/lib/env";
import {
  cell,
  countingDb,
  D0,
  day,
  dumpAnalytics,
  NOW,
  PLAN,
  reference,
  resetAnalyticsTables,
  seedFixture,
  TODAY_N,
  WALLETS,
} from "./analytics-helpers";
import { BASE, randomAddress } from "./helpers";
import { sessionFor } from "./insights-helpers";

/** Run ticks until nothing is pending; returns every step's result. */
async function settle(db: D1Database = env.DB, now = NOW, pageSize?: number) {
  const out = [];
  for (let i = 0; i < 60; i++) {
    const r = await analyticsStep(db, { now, pageSize });
    out.push(r);
    if (!r.pending) return out;
  }
  throw new Error("rollup never settled");
}

async function rows(sql: string, ...bind: unknown[]) {
  return (
    await env.DB.prepare(sql)
      .bind(...bind)
      .all()
  ).results as Record<string, number | string>[];
}
async function value(d: string, metric: string, dim = ""): Promise<number> {
  const r = await rows(
    "SELECT value FROM analytics_daily WHERE day = ? AND metric = ? AND dim = ?",
    d,
    metric,
    dim,
  );
  return (r[0]?.value as number | undefined) ?? 0;
}

describe("small cells", () => {
  it("keeps cells of 5 or more and merges the rest into other", () => {
    const d = cellDims([
      { key: "a", players: 9 },
      { key: "b", players: 4 },
      { key: "c", players: 3 },
    ]);
    expect(d.get("a")).toBe("a");
    expect(d.get("b")).toBe(ANALYTICS_OTHER);
    expect(d.get("c")).toBe(ANALYTICS_OTHER);
  });
  it("a cell of exactly 5 stays, a cell of 4 does not", () => {
    const d = cellDims([
      { key: "five", players: ANALYTICS_MIN_CELL },
      { key: "four", players: ANALYTICS_MIN_CELL - 1 },
    ]);
    expect(d.get("five")).toBe("five");
    expect(d.get("four")).toBeNull();
  });
  it("drops other when the merged group is still under 5", () => {
    const d = cellDims([
      { key: "a", players: 2 },
      { key: "b", players: 2 },
    ]);
    expect(d.get("a")).toBeNull();
    expect(d.get("b")).toBeNull();
  });
  it("mode cells under 5 players are merged, and a merged cell that reaches 5 is written", () => {
    const rowsOut = buildDailyRows(
      {
        dau: [],
        fresh: [],
        wau: [],
        mau: [],
        modes: [
          { day: "2026-11-02", mode: "classic", tickets: 30, players: 12 },
          { day: "2026-11-02", mode: "sprint", tickets: 6, players: 3 },
          { day: "2026-11-02", mode: "bonus", tickets: 4, players: 2 },
        ],
        vaults: [],
        crowd: [],
        joins: [],
        posts: [],
      },
      "2026-11-02",
      "2026-11-02",
    );
    const get = (m: string, dim: string) => rowsOut.get(`2026-11-02\u0000${m}\u0000${dim}`)?.value;
    expect(get("tickets_by_mode", "classic")).toBe(30);
    expect(get("tickets_by_mode", "sprint")).toBeUndefined();
    expect(get("tickets_by_mode", ANALYTICS_OTHER)).toBe(10);
    expect(get("players_by_mode", ANALYTICS_OTHER)).toBe(5);
    expect(get("tickets", "")).toBe(40);
  });
  it("a private community is never named, even with many players", () => {
    const out = buildDailyRows(
      {
        dau: [],
        fresh: [],
        wau: [],
        mau: [],
        modes: [],
        vaults: [],
        crowd: [],
        joins: [
          { day: "2026-11-02", id: "open-one", pub: 1, n: 8, players: 8 },
          { day: "2026-11-02", id: "secret-club", pub: 0, n: 9, players: 9 },
          { day: "2026-11-02", id: "tiny", pub: 1, n: 6, players: 3 },
          { day: "2026-11-02", id: "tiny2", pub: 1, n: 2, players: 2 },
        ],
        posts: [],
      },
      "2026-11-02",
      "2026-11-02",
    );
    const dims = [...out.values()].filter((r) => r.metric === "community_joins").map((r) => r.dim);
    expect(dims).toContain("open-one");
    expect(dims).not.toContain("secret-club");
    expect(dims).not.toContain("tiny");
    expect(JSON.stringify([...out.values()])).not.toContain("secret-club");
  });
});

describe("rows", () => {
  it("skips zeros and writes only what changed", () => {
    const next = new Map<string, Row>();
    addRow(next, "d", "m", "", 0);
    addRow(next, "d", "m", "x", 3);
    addRow(next, "d", "n", "", 5);
    const existing: Row[] = [
      { day: "d", metric: "m", dim: "x", value: 3 },
      { day: "d", metric: "old", dim: "", value: 1 },
    ];
    const diff = diffRows(existing, next);
    expect(diff.upserts).toEqual([{ day: "d", metric: "n", dim: "", value: 5 }]);
    expect(diff.deletes).toEqual([{ day: "d", metric: "old", dim: "", value: 1 }]);
  });
  it("week math: a Monday and a Sunday of the same week agree", () => {
    expect(mondayOf("2026-11-02")).toBe("2026-11-02");
    expect(mondayOf("2026-11-08")).toBe("2026-11-02");
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
  });
});

describe("rollup against a 20-player fixture", () => {
  beforeEach(async () => {
    await resetAnalyticsTables();
    clearPanelCache();
    await seedFixture();
  });

  it("matches direct SQL counts for DAU, WAU, MAU and new vs returning", async () => {
    await settle();
    const ref = reference();
    const direct = await rows(
      `SELECT date(entry_at, 'unixepoch') AS d, COUNT(DISTINCT owner) AS n, COUNT(*) AS t
       FROM tickets GROUP BY d`,
    );
    expect(direct.length).toBeGreaterThan(10);
    for (const r of direct) {
      expect(await value(r.d as string, "dau")).toBe(r.n);
      expect(await value(r.d as string, "tickets")).toBe(r.t);
    }
    for (let n = 0; n <= TODAY_N; n++) {
      expect(await value(day(n), "dau")).toBe(ref.dau(n));
      if (ref.dau(n) > 0) {
        expect(await value(day(n), "new_players")).toBe(ref.fresh(n));
        expect(await value(day(n), "returning_players")).toBe(ref.dau(n) - ref.fresh(n));
      }
      expect(await value(day(n), "wau")).toBe(ref.wau(n));
      expect(await value(day(n), "mau")).toBe(ref.mau(n));
    }
  });

  it("matches retention D1, D7 and D30 by first-ticket week; small cohorts merge into other", async () => {
    await settle();
    const ref = reference();
    // Weeks 0 (8 players) and 1 (5 players) are big enough; weeks 2 (4) and 3 (3) merge to 7.
    for (const w of [0, 1]) {
      const members = ref.cohorts.get(w) as number[];
      const key = cell(w);
      expect(await value(key, "cohort_size")).toBe(members.length);
      for (const n of [1, 7, 30]) {
        const r = ref.retention(members, n);
        expect(await value(key, `ret_d${n}`)).toBe(r.retained);
        expect(await value(key, `ret_d${n}_base`)).toBe(r.base);
      }
    }
    expect(await value(cell(2), "cohort_size")).toBe(0);
    expect(await value(cell(3), "cohort_size")).toBe(0);
    const merged = [...(ref.cohorts.get(2) as number[]), ...(ref.cohorts.get(3) as number[])];
    expect(await value(ANALYTICS_OTHER, "cohort_size")).toBe(merged.length);
    expect(await value(ANALYTICS_OTHER, "ret_d1")).toBe(ref.retention(merged, 1).retained);
    expect(await value(ANALYTICS_OTHER, "ret_d1_base")).toBe(ref.retention(merged, 1).base);
    // Checked by hand. D1 of week 0: w0, w1, w2 (day 1) and w4, w5 (day 3). D7: w0 and w1 (day 7), w4 (day 9).
    expect(await value(cell(0), "ret_d1")).toBe(5);
    expect(await value(cell(0), "ret_d7")).toBe(3);
  });

  it("matches the sign-in funnel and churn", async () => {
    await settle();
    const ref = reference();
    // Week 0 sign-ins: 8 players of the first cohort plus 2 who never played.
    expect(await value(cell(0), "fn_signed_in")).toBe(10);
    expect(await value(cell(0), "fn_first_ticket")).toBe(8);
    const second = PLAN.slice(0, 8).filter((p) => p.length >= 2).length;
    const regular = PLAN.slice(0, 8).filter((p) => p.length >= 3).length;
    expect(await value(cell(0), "fn_second_day")).toBe(second);
    expect(await value(cell(0), "fn_regular")).toBe(regular);
    expect(await value(day(TODAY_N), "churn_total")).toBe(20);
    expect(await value(day(TODAY_N), "churn_active")).toBe(ref.active14);
    expect(await value(day(TODAY_N), "churn_churned")).toBe(ref.churned14);
  });

  it("vault participation buckets count vaults by tickets", async () => {
    await settle();
    const sizes = await rows("SELECT tickets FROM rounds");
    const bucket = (n: number) => (n < 5 ? "1-4" : n < 10 ? "5-9" : n < 25 ? "10-24" : "25+");
    const want = new Map<string, number>();
    for (const r of sizes)
      want.set(bucket(r.tickets as number), (want.get(bucket(r.tickets as number)) ?? 0) + 1);
    for (const b of ["1-4", "5-9", "10-24", "25+"]) {
      const got = (
        await rows(
          "SELECT COALESCE(SUM(value), 0) AS v FROM analytics_daily WHERE metric = 'vaults_by_size' AND dim = ?",
          b,
        )
      )[0]?.v;
      expect(got).toBe(want.get(b) ?? 0);
    }
  });

  it("a second run changes nothing and writes nothing", async () => {
    await settle();
    const before = await dumpAnalytics();
    const again = await settle();
    expect(again.reduce((s, r) => s + r.written + r.deleted, 0)).toBe(0);
    expect(await dumpAnalytics()).toEqual(before);
  });

  it("rebuild from scratch equals the incremental result", async () => {
    // Incremental: the history arrives in two halves, an hour apart.
    await env.DB.prepare("DELETE FROM tickets WHERE entry_at >= ?")
      .bind(Date.parse(`${day(20)}T00:00:00Z`) / 1000)
      .run();
    await settle(env.DB, NOW - 30 * 86_400);
    await seedFixtureTail();
    await settle();
    const incremental = await dumpAnalytics();
    await resetAnalytics(env.DB);
    await settle();
    expect(await dumpAnalytics()).toEqual(incremental);
  });

  it("pages through tickets with a cursor and finishes in the same place", async () => {
    const one = await settle();
    const whole = await dumpAnalytics();
    await resetAnalytics(env.DB);
    const paged = await settle(env.DB, NOW, 7);
    expect(paged.length).toBeGreaterThan(one.length);
    expect(await dumpAnalytics()).toEqual(whole);
  });

  it("stays under the call cap on every step", async () => {
    const { db, seen } = countingDb(env.DB);
    for (let i = 0; i < 60; i++) {
      const before = seen.calls;
      const r = await analyticsStep(db, { now: NOW, pageSize: 25 });
      expect(seen.calls - before).toBeLessThanOrEqual(MAX_CALLS);
      expect(r.calls).toBe(seen.calls - before);
      if (!r.pending) break;
    }
    // An idle tick is cheap: the state read and one empty ticket page.
    const idle = seen.calls;
    await analyticsStep(db, { now: NOW });
    expect(seen.calls - idle).toBeLessThanOrEqual(2);
  });

  it("a failed write resumes from the cursor and ends with the same rows", async () => {
    await settle();
    const whole = await dumpAnalytics();
    await resetAnalytics(env.DB);
    let failed = false;
    const { db, seen } = countingDb(env.DB, (sql) => {
      if (!failed && sql.some((s) => s.includes("INSERT OR IGNORE INTO analytics_player_days"))) {
        failed = true;
        return true;
      }
      return false;
    });
    await expect(analyticsStep(db, { now: NOW, pageSize: 25 })).rejects.toThrow("D1 unavailable");
    expect(seen.failed).toBe(1);
    expect((await rows("SELECT COUNT(*) AS n FROM analytics_player_days"))[0]?.n).toBe(0);
    expect((await rows("SELECT COUNT(*) AS n FROM analytics_state"))[0]?.n).toBe(0);
    await settle(db, NOW, 25);
    expect(await dumpAnalytics()).toEqual(whole);
  });

  it("never stores or serves a wallet in analytics_daily", async () => {
    await settle();
    const all = JSON.stringify(await rows("SELECT * FROM analytics_daily"));
    for (const w of WALLETS) expect(all).not.toContain(w);
  });
});

/** The fixture's second half, for the incremental test. */
async function seedFixtureTail() {
  await env.DB.batch([env.DB.prepare("DELETE FROM tickets")]);
  const { seedFixture: again } = await import("./analytics-helpers");
  await env.DB.batch([env.DB.prepare("DELETE FROM rounds"), env.DB.prepare("DELETE FROM players")]);
  await again();
}

describe("analytics job", () => {
  beforeEach(async () => {
    await resetAnalyticsTables();
    await seedFixture();
  });
  const at = (minute: number) => Date.UTC(2026, 11, 12, 5, minute);

  it("does nothing, and touches no table, while the flag is off", async () => {
    const { db, seen } = countingDb(env.DB);
    await analyticsJob.run(
      { ...env, DB: db, FEATURE_ANALYTICS: "off" } as Env,
      createExecutionContext(),
      at(23),
    );
    expect(seen.calls).toBe(0);
    await analyticsJob.run(
      { ...env, DB: db, FEATURE_ANALYTICS: undefined } as Env,
      createExecutionContext(),
      at(23),
    );
    expect(seen.calls).toBe(0);
  });

  it("returns at once on a minute that is not its own", async () => {
    const { db, seen } = countingDb(env.DB);
    await analyticsJob.run(
      { ...env, DB: db, FEATURE_ANALYTICS: "on" } as Env,
      createExecutionContext(),
      at(11),
    );
    expect(seen.calls).toBe(0);
  });

  it("works on minute 23 and keeps going on catch-up minutes until idle", async () => {
    const { db, seen } = countingDb(env.DB);
    const e = { ...env, DB: db, FEATURE_ANALYTICS: "on" } as Env;
    const hourStart = Date.UTC(2026, 11, 12, 5, 0);
    await analyticsJob.run(e, createExecutionContext(), hourStart + 23 * 60_000);
    expect(seen.calls).toBeGreaterThan(1);
    expect(seen.calls).toBeLessThanOrEqual(MAX_CALLS);
    // History is pending: the 33rd minute continues; idle minutes at :43 and :53 finish or skip.
    for (const m of [33, 43, 53, 3, 13, 23, 33, 43]) {
      const before = seen.calls;
      await analyticsJob.run(e, createExecutionContext(), hourStart + m * 60_000);
      expect(seen.calls - before).toBeLessThanOrEqual(MAX_CALLS);
    }
    expect((await rows("SELECT COUNT(*) AS n FROM analytics_daily"))[0]?.n).toBeGreaterThan(50);
  });
});

describe("admin API", () => {
  const admin = randomAddress();
  const other = randomAddress();
  const on = {
    FEATURE_ANALYTICS: "on",
    ADMIN_WALLETS: `${randomAddress()}, ${admin}`,
  } as Partial<Env>;
  async function call(
    path: string,
    overrides: Partial<Env>,
    init: { cookie?: string; body?: unknown; method?: string } = {},
  ) {
    const ctx = createExecutionContext();
    const headers: Record<string, string> = {
      "cf-connecting-ip": `10.9.${(Math.random() * 250) | 0}.${(Math.random() * 250) | 0}`,
    };
    if (init.cookie) headers.cookie = init.cookie;
    if (init.body !== undefined) headers["content-type"] = "application/json";
    const res = await worker.fetch(
      new Request(`${BASE}${path}`, {
        method: init.method ?? (init.body === undefined ? "GET" : "POST"),
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }) as Parameters<typeof worker.fetch>[0],
      { ...env, ...overrides },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    return res;
  }
  const PANELS = ["players", "retention", "funnel", "crowd", "engagement", "ai"];

  beforeEach(async () => {
    await resetAnalyticsTables();
    clearPanelCache();
    await seedFixture();
    await settle();
  });

  it("answers 404 when the flag is off, even for an admin", async () => {
    const cookie = await sessionFor(admin);
    for (const p of PANELS) {
      expect(
        (
          await call(
            `/api/v1/admin/analytics/${p}`,
            { ...on, FEATURE_ANALYTICS: "off" },
            { cookie },
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await call(
            `/api/v1/admin/analytics/${p}`,
            { ...on, FEATURE_ANALYTICS: undefined },
            { cookie },
          )
        ).status,
      ).toBe(404);
    }
  });

  it("answers 404 to anonymous visitors and to signed-in wallets that are not admins", async () => {
    const cookie = await sessionFor(other);
    for (const p of PANELS) {
      expect((await call(`/api/v1/admin/analytics/${p}`, on)).status).toBe(404);
      expect((await call(`/api/v1/admin/analytics/${p}`, on, { cookie })).status).toBe(404);
    }
    expect((await call("/api/v1/admin/analytics/rebuild", on, { cookie, body: {} })).status).toBe(
      404,
    );
    expect(
      (
        await call("/api/v1/admin/analytics/eval-runs", on, {
          cookie,
          body: { model: "m", cases: 1, passed: 1 },
        })
      ).status,
    ).toBe(404);
  });

  it("serves every panel to an admin, and none of them carries a wallet", async () => {
    const cookie = await sessionFor(admin);
    for (const p of PANELS) {
      const res = await call(`/api/v1/admin/analytics/${p}`, on, { cookie });
      expect(res.status).toBe(200);
      const text = await res.text();
      for (const w of WALLETS) expect(text).not.toContain(w);
      expect(text).not.toContain(admin);
    }
    const players = (await (
      await call("/api/v1/admin/analytics/players?days=90", on, { cookie })
    ).json()) as {
      days: { day: string; dau: number }[];
      ticketsPerPlayer: number | null;
    };
    expect(players.days).toHaveLength(90);
    expect(players.days.find((d) => d.day === day(0))?.dau).toBe(4);
    expect(players.ticketsPerPlayer).toBeCloseTo(1, 5);
    const retention = (await (
      await call("/api/v1/admin/analytics/retention", on, { cookie })
    ).json()) as {
      cohorts: { week: string; size: number }[];
    };
    expect(retention.cohorts.map((c) => c.week)).toContain(ANALYTICS_OTHER);
    expect(retention.cohorts.find((c) => c.week === cell(2))).toBeUndefined();
  });

  it("rejects a bad range", async () => {
    const cookie = await sessionFor(admin);
    expect((await call("/api/v1/admin/analytics/players?days=1000", on, { cookie })).status).toBe(
      400,
    );
  });

  it("rebuild wipes the rollup tables, and the job fills them again", async () => {
    const cookie = await sessionFor(admin);
    const res = await call("/api/v1/admin/analytics/rebuild", on, { cookie, body: {} });
    expect(res.status).toBe(200);
    expect((await rows("SELECT COUNT(*) AS n FROM analytics_daily"))[0]?.n).toBe(0);
    await settle();
    expect((await rows("SELECT COUNT(*) AS n FROM analytics_daily"))[0]?.n).toBeGreaterThan(50);
  });

  it("records an eval run (counts only) and the AI panel shows its pass rate", async () => {
    const cookie = await sessionFor(admin);
    const bad = await call("/api/v1/admin/analytics/eval-runs", on, {
      cookie,
      body: { model: "m", cases: 2, passed: 3 },
    });
    expect(bad.status).toBe(400);
    const ok = await call("/api/v1/admin/analytics/eval-runs", on, {
      cookie,
      body: {
        model: "@cf/test/model",
        cases: 40,
        passed: 38,
        groups: { grounded: { cases: 20, passed: 19 } },
      },
    });
    expect(ok.status).toBe(200);
    clearPanelCache();
    const ai = (await (await call("/api/v1/admin/analytics/ai", on, { cookie })).json()) as {
      evalPassRate: number;
    };
    expect(ai.evalPassRate).toBeCloseTo(0.95, 5);
  });
});

describe("AI health panel", () => {
  beforeEach(async () => {
    await resetAnalyticsTables();
    clearPanelCache();
  });

  it("says the assistant's tables are missing instead of failing", async () => {
    // The assistant's migration is applied in this suite, so hide its table to see the fallback.
    await env.DB.prepare("ALTER TABLE ai_budget RENAME TO ai_budget_hidden").run();
    try {
      const p = await aiPanel(env.DB, NOW);
      expect(p.available).toBe(false);
      expect(p.totalUsed).toBe(0);
      expect(p.cacheHitRate).toBeNull();
      expect(p.neurons.map((n) => n.bucket)).toContain("chat");
    } finally {
      await env.DB.prepare("ALTER TABLE ai_budget_hidden RENAME TO ai_budget").run();
      clearPanelCache();
    }
  });

  it("reads the counters the assistant reports", async () => {
    const e = { ...env, FEATURE_ANALYTICS: "on" } as Env;
    const t = NOW * 1000;
    for (let i = 0; i < 4; i++) await countAi(e, "ai_answers", 1, t);
    await countAi(e, "ai_cached", 1, t);
    await countAi(e, "ai_fallback", 1, t);
    await countAi(e, "ai_up", 2, t);
    await countAi({ ...env, FEATURE_ANALYTICS: "off" } as Env, "ai_down", 1, t);
    const p = await aiPanel(env.DB, NOW);
    expect(p.cacheHitRate).toBeCloseTo(0.25, 5);
    expect(p.fallbackRate).toBeCloseTo(0.25, 5);
    expect(p.thumbs).toEqual({ up: 2, down: 0 });
  });

  it("the daily pass leaves the assistant's counters alone", async () => {
    await seedFixture();
    const e = { ...env, FEATURE_ANALYTICS: "on" } as Env;
    await countAi(e, "ai_answers", 3, NOW * 1000);
    await settle();
    const v = await value(new Date(NOW * 1000).toISOString().slice(0, 10), "ai_answers");
    expect(v).toBe(3);
  });
});

describe("slow rows", () => {
  it("stores the days from sign-in to first ticket and merges small sign-in weeks", () => {
    const out = buildSlowRows(
      {
        retention: [],
        funnel: [
          {
            week: "2026-11-02",
            signed: 6,
            first_ticket: 3,
            first_ticket_days: 6,
            second_day: 2,
            regular: 1,
          },
          {
            week: "2026-11-09",
            signed: 4,
            first_ticket: 4,
            first_ticket_days: 0,
            second_day: 1,
            regular: 0,
          },
        ],
        churn: [],
      },
      "2026-11-20",
    );
    const get = (d: string, m: string) => out.get(`${d}\u0000${m}\u0000`)?.value;
    expect(get("2026-11-02", "fn_first_ticket_days")).toBe(6);
    expect(get("2026-11-09", "fn_signed_in")).toBeUndefined();
    expect(get(ANALYTICS_OTHER, "fn_signed_in")).toBeUndefined(); // 4 players alone: dropped
  });
  it("builds nothing from nothing", () => {
    expect(buildSlowRows({ retention: [], funnel: [], churn: [] }, D0).size).toBe(0);
  });
});
