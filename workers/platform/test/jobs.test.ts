// The cron job registry: every job runs, in order, and one throwing job doesn't stop the rest.
import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { type Job, jobs, runJobs } from "../src/jobs";
import { CronBudget, CRON_EXTERNAL_LIMIT, CronBudgetExceeded } from "../src/lib/cron-budget";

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
