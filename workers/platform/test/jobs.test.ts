// The cron job registry: every job runs, in order, and one throwing job doesn't stop the rest.
import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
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
