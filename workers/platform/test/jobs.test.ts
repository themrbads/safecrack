// The cron job registry: every job runs, in order, and one throwing job doesn't stop the rest.
import { createExecutionContext, createScheduledController, env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { lockDueRounds } from "../src/indexer/publish";
import { runCron } from "../src/index";
import { scheduled } from "../src/indexer/scheduled";
import { type Job, jobs, runJobs } from "../src/jobs";
import { retentionJob } from "../src/safety/retention";
import {
  CronBudget,
  CRON_D1_LIMIT,
  CRON_EXTERNAL_LIMIT,
  CronBudgetExceeded,
} from "../src/lib/cron-budget";

describe("runJobs", () => {
  it("runs every job in order and survives a failing one", async () => {
    const ran: string[] = [];
    const list: Job[] = [
      { name: "a", run: async () => void ran.push("a") },
      {
        name: "boom",
        run: async () => {
          ran.push("boom");
          throw new Error("job down");
        },
      },
      { name: "c", run: async (_env, _ctx, t) => void ran.push(`c:${t}`) },
    ];
    await runJobs(env, createExecutionContext(), 60_000, list);
    expect(ran).toEqual(["a", "boom", "c:60000"]);
  });
});

describe("runCron", () => {
  it("runs the jobs even when the indexer step throws", async () => {
    const ran: string[] = [];
    const controller = { scheduledTime: 120_000, cron: "*/1 * * * *", noRetry() {} };
    await runCron(controller, env, createExecutionContext(), {
      indexer: async () => {
        ran.push("indexer");
        throw new Error("rpc down");
      },
      jobs: async (_env, _ctx, t) => void ran.push(`jobs:${t}`),
    });
    expect(ran).toEqual(["indexer", "jobs:120000"]);
  });
});

describe("scheduled budget", () => {
  it("shares the budget after the indexer, defers exhausted fetches, and runs internal work", async () => {
    const redirects: Array<RequestInit["redirect"]> = [];
    const send = async (_input: RequestInfo | URL, init?: RequestInit) => {
      redirects.push(init?.redirect);
      return new Response();
    };
    const budget = new CronBudget(send);
    for (let i = 0; i < CRON_EXTERNAL_LIMIT - 1; i++) {
      await budget.fetch("https://example.test");
    }
    let finished = false;
    const list: Job[] = [
      {
        name: "external",
        async run(_env, _ctx, _time, shared) {
          expect(shared).toBe(budget);
          await shared?.fetch("https://example.test", { redirect: "manual" });
          await expect(shared?.fetch("https://example.test")).rejects.toBeInstanceOf(
            CronBudgetExceeded,
          );
          throw new CronBudgetExceeded();
        },
      },
      {
        name: "internal",
        run: async () => {
          finished = true;
        },
      },
    ];
    await runJobs(env, createExecutionContext(), 0, list, budget);
    expect(finished).toBe(true);
    expect(redirects).toEqual(Array(CRON_EXTERNAL_LIMIT).fill("manual"));
    expect(new CronBudget(send).remaining).toBe(CRON_EXTERNAL_LIMIT);
  });

  it("counts executed statements and batches, leaving room for a due vault lock", async () => {
    const now = 1_800_000_000;
    await env.DB.prepare(
      "INSERT INTO rounds (address, pool, round_id, state, lock_ts) VALUES ('budget-lock', 'budget-pool', 35, 0, ?)",
    )
      .bind(now)
      .run();
    const budget = new CronBudget();
    const db = budget.d1.bind(env.DB, 2);
    // Preparing and binding do not spend a call. A batch costs one, regardless of its size.
    const select = db.prepare("SELECT ?1 AS answer").bind(42);
    expect(budget.d1.remaining).toBe(CRON_D1_LIMIT);
    await db.batch([select, select, select]);
    expect(await select.first<number>("answer")).toBe(42);
    expect((await select.all()).results).toHaveLength(1);
    expect(await select.raw({ columnNames: true })).toEqual([["answer"], [42]]);
    const session = db.withSession();
    await session.batch([session.prepare("SELECT 1"), session.prepare("SELECT 2")]);
    while (budget.d1.remaining > 2) await select.run();
    await expect(select.first()).rejects.toBeInstanceOf(CronBudgetExceeded);
    expect(budget.d1.remaining).toBe(2);

    const send = vi.fn(async () => ({
      metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
    }));
    const bindings = {
      ...env,
      RPC_URL: "https://example.test",
      EVENTS: {
        send,
        sendBatch: env.EVENTS.sendBatch.bind(env.EVENTS),
        metrics: env.EVENTS.metrics.bind(env.EVENTS),
      },
    };
    await scheduled(
      createScheduledController({ scheduledTime: now * 1000 }),
      bindings,
      createExecutionContext(),
      budget,
    );
    expect(send).toHaveBeenCalledWith({
      events: [expect.objectContaining({ id: "budget-lock:lock:VaultLocked" })],
    });
    expect(budget.d1.remaining).toBe(0);
    expect(budget.remaining).toBe(CRON_EXTERNAL_LIMIT);
    expect(await lockDueRounds(new CronBudget().d1.bind(env.DB), now)).toEqual([]);
  });

  it("shares D1 capacity across scheduled jobs and defers later jobs to a new invocation", async () => {
    const budget = new CronBudget();
    const premium = budget.d1.bind(env.DB);
    for (let i = 0; i < CRON_D1_LIMIT - 1; i++) await premium.prepare("SELECT 1").run();
    const ran: string[] = [];
    const list: Job[] = [
      {
        name: "spend-last",
        async run(bindings) {
          await bindings.DB.prepare("SELECT 1").run();
          ran.push("last-query");
          await bindings.DB.prepare("SELECT 1").run();
          ran.push("over-budget");
        },
      },
      {
        name: "waiting",
        async run(bindings) {
          await bindings.DB.prepare("SELECT 1").run();
          ran.push("next-tick");
        },
      },
    ];
    await runJobs(env, createExecutionContext(), 0, list, budget);
    expect(ran).toEqual(["last-query"]);
    await runJobs(env, createExecutionContext(), 60_000, list.slice(1), new CronBudget());
    expect(ran).toEqual(["last-query", "next-tick"]);
  });

  it("staggers the heavy jobs and preserves the sweep and prune times", () => {
    const heavy = jobs.filter((job) =>
      ["progression", "insights.crowd", "leaderboards"].includes(job.name),
    );
    const at = (minute: number) => heavy.filter((job) => job.due?.(minute)).map((job) => job.name);
    for (let minute = 0; minute < 60; minute++) {
      expect(at(minute).length).toBeLessThanOrEqual(1);
    }
    expect(at(0)).toEqual(["leaderboards"]);
    expect(at(5)).toEqual([]);
    expect(at(6)).toEqual(["progression"]);
    expect(at(7)).toEqual(["insights.crowd"]);
    expect(at(17)).toEqual([]);
  });
});

describe("minute-keyed jobs that were deferred", () => {
  const at = (minute: number) => Date.UTC(2026, 0, 5, 10, minute);
  const hourly = (ran: number[], run?: () => Promise<void>): Job => ({
    name: "hourly",
    due: (minute) => minute === 17,
    catchUp: (minute) => minute === 17,
    async run(_env, _ctx, time) {
      await run?.();
      ran.push(time);
    },
  });
  const spent = async () => {
    const budget = new CronBudget();
    const db = budget.d1.bind(env.DB);
    while (budget.d1.remaining > 0) await db.prepare("SELECT 1").run();
    return budget;
  };

  it("runs on a later tick, with the time it missed, when the D1 budget was used up", async () => {
    await env.CACHE.delete("cron:deferred");
    const ran: number[] = [];
    const list = [hourly(ran)];
    await runJobs(env, createExecutionContext(), at(17), list, await spent());
    expect(ran).toEqual([]);
    await runJobs(env, createExecutionContext(), at(18), list, new CronBudget());
    expect(ran).toEqual([at(17)]);
    await runJobs(env, createExecutionContext(), at(19), list, new CronBudget());
    expect(ran).toEqual([at(17)]);
    expect(await env.CACHE.get("cron:deferred")).toBeNull();
  });

  it("keeps waiting while the budget stays short, and catches up when a job defers itself", async () => {
    await env.CACHE.delete("cron:deferred");
    const ran: number[] = [];
    let full = true;
    const list = [
      hourly(ran, async () => {
        if (full) throw new CronBudgetExceeded("D1");
      }),
    ];
    await runJobs(env, createExecutionContext(), at(17), list, new CronBudget());
    await runJobs(env, createExecutionContext(), at(18), list, await spent());
    expect(JSON.parse((await env.CACHE.get("cron:deferred")) as string)).toEqual({
      hourly: at(17),
    });
    full = false;
    await runJobs(env, createExecutionContext(), at(19), list, new CronBudget());
    expect(ran).toEqual([at(17)]);
  });

  it("does not catch up after an ordinary failure, or a run too old to matter", async () => {
    await env.CACHE.delete("cron:deferred");
    const ran: number[] = [];
    const list = [
      hourly(ran, async () => {
        throw new Error("job down");
      }),
    ];
    await runJobs(env, createExecutionContext(), at(17), list, new CronBudget());
    expect(await env.CACHE.get("cron:deferred")).toBeNull();

    await env.CACHE.put("cron:deferred", JSON.stringify({ hourly: at(17) }));
    await runJobs(
      env,
      createExecutionContext(),
      at(17) + 51 * 60_000,
      [hourly(ran)],
      new CronBudget(),
    );
    expect(ran).toEqual([]);
  });

  it("runs the real hourly retention at :18 after :17 was deferred", async () => {
    await env.CACHE.delete("cron:deferred");
    await env.DB.prepare("DELETE FROM mod_pauses").run();
    await env.DB.prepare(
      "INSERT INTO mod_pauses (wallet, until, reason, created_at) VALUES ('retention-w', ?, 'test', 1)",
    )
      .bind(Math.floor(at(0) / 1000))
      .run();
    const rows = () => env.DB.prepare("SELECT COUNT(*) n FROM mod_pauses").first<number>("n");
    const list = [retentionJob];
    await runJobs(env, createExecutionContext(), at(17), list, await spent());
    expect(await rows()).toBe(1);
    expect(JSON.parse((await env.CACHE.get("cron:deferred")) as string)).toEqual({
      "safety-retention": at(17),
    });
    await runJobs(env, createExecutionContext(), at(18), list, new CronBudget());
    expect(await rows()).toBe(0);
    expect(await env.CACHE.get("cron:deferred")).toBeNull();
  });

  it("marks the minute-keyed jobs as catching up", () => {
    const names = jobs.filter((job) => job.catchUp).map((job) => job.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "discussions-media-cleanup",
        "discussions-trending",
        "insights.crowd",
        "safety-retention",
      ]),
    );
    const crowd = jobs.find((job) => job.name === "insights.crowd") as Job;
    expect([7, 27, 37, 47, 57].every((m) => crowd.due?.(m) && crowd.catchUp?.(m))).toBe(true);
    expect(crowd.due?.(17)).toBe(false);
  });
});

describe("cron budget fetch", () => {
  // Workers reject redirect: "error" ("Use follow or manual"); miniflare accepted it, which
  // stopped the production indexer for days while every test passed.
  it("only ever sends redirect values Workers accept, and refuses an unasked-for redirect", async () => {
    const seen: (RequestInit["redirect"] | undefined)[] = [];
    let status = 200;
    const send = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init?.redirect);
      return new Response("{}", { status, headers: status === 302 ? { location: "/x" } : {} });
    }) as typeof fetch;
    const budget = new CronBudget(send);
    expect((await budget.fetch("https://rpc.example", { method: "POST" })).status).toBe(200);
    status = 302;
    await expect(budget.fetch("https://rpc.example")).rejects.toThrow(/redirect 302/);
    expect((await budget.fetch("https://rpc.example", { redirect: "manual" })).status).toBe(302);
    expect(seen.every((r) => r === "manual" || r === "follow")).toBe(true);
  });
});
