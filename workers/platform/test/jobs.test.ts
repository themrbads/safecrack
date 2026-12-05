// The cron job registry: every job runs, in order, and one throwing job doesn't stop the rest.
import { createExecutionContext, createScheduledController, env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { lockDueRounds } from "../src/indexer/publish";
import { scheduled } from "../src/indexer/scheduled";
import { type Job, jobs, runJobs } from "../src/jobs";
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
    expect(redirects).toEqual([...Array(CRON_EXTERNAL_LIMIT - 1).fill("error"), "manual"]);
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
