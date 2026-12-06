// The cron job registry: every job runs, in order, and one throwing job doesn't stop the rest.
import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { runCron } from "../src/index";
import { type Job, runJobs } from "../src/jobs";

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
