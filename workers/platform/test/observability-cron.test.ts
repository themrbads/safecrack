// The observed cron tick: the sampler's writes and budget, the wrapper that records job results,
// the rows rule, dead letters, alerts and the usage query. Failure paths included: a budget that
// runs out, a webhook that is down, a database that refuses the dead-letter row.
import { createExecutionContext, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consumers, handleQueue } from "../src/indexer/publish";
import type { Job } from "../src/jobs";
import { CRON_EXTERNAL_LIMIT, CronBudget, CronBudgetExceeded } from "../src/lib/cron-budget";
import type { Env } from "../src/lib/env";
import { sendAlert } from "../src/observability/alerts";
import { runObservedJobs } from "../src/observability/cron";
import {
  deadLetterIfSpent,
  isBudgetError,
  observe,
  resetJobMemory,
  rowsToWrite,
} from "../src/observability/job-runs";
import type { Probes } from "../src/observability/probes";
import { fetchUsage, forgetLevel } from "../src/observability/quota";
import { healthSamplerJob, runSampler } from "../src/observability/sampler";

const T0 = Date.UTC(2027, 0, 15, 10, 0, 0); // :00, a heartbeat minute
const at = (minute: number) => T0 + minute * 60_000;
const on = { ...env, FEATURE_STATUS: "on" } as Env;

const healthy: Probes = {
  kv: async () => {},
  rpc: async () => ({ ms: 100, newest: null }),
  oracle: async () => ({ age: 3, missing: false }),
  crank: async () => null,
  realtime: async () => {},
};

const count = async (table: string) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n ?? 0;

beforeEach(async () => {
  resetJobMemory();
  forgetLevel();
  await env.DB.batch(
    [
      "health_samples",
      "health_daily",
      "health_alerts",
      "quota_usage",
      "job_runs",
      "dead_letters",
      "notifications",
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

describe("runSampler", () => {
  it("a quiet minute is two D1 calls and no subrequest", async () => {
    const budget = new CronBudget();
    const meter = { ...on, DB: budget.d1.bind(env.DB) } as Env;
    await runSampler(meter, undefined, at(10), { probes: healthy, fetcher: budget.fetch });
    expect(budget.d1.remaining).toBe(48); // one read batch, one write batch
    expect(budget.remaining).toBe(CRON_EXTERNAL_LIMIT);
    expect(await count("health_samples")).toBe(1);
    const daily = await env.DB.prepare("SELECT minutes FROM health_daily").first<{
      minutes: number;
    }>();
    expect(daily?.minutes).toBe(1);
  });

  it("writes the shed level on the sample row itself, in the same batch", async () => {
    await runSampler({ ...on, SHED_LEVEL: "3" } as Env, undefined, at(10), { probes: healthy });
    const row = await env.DB.prepare("SELECT shed_level FROM health_samples").first<{
      shed_level: number;
    }>();
    expect(row?.shed_level).toBe(3);
  });

  it("the flag off writes nothing", async () => {
    await runSampler(env, undefined, at(10), { probes: healthy });
    expect(await count("health_samples")).toBe(0);
  });

  it("passes the cron budget's fetch to the probes, the usage query and the webhook", async () => {
    const send = vi.fn(async () => new Response("{}", { status: 200 }));
    const budget = new CronBudget(send as unknown as typeof fetch);
    const seen: string[] = [];
    const probes: Probes = {
      ...healthy,
      rpc: async (_e, f) => {
        await f?.("https://rpc.test/");
        seen.push("rpc");
        return { ms: 1, newest: null };
      },
      oracle: async (_e, _n, f) => {
        await f?.("https://rpc.test/");
        return { age: 1, missing: false };
      },
      crank: async (_e, _n, f) => {
        await f?.("https://crank.test/");
        return 5;
      },
    };
    const e = {
      ...on,
      CRANK_STATUS_URL: "https://crank.test/",
      CF_ANALYTICS_TOKEN: "tok",
      CF_ACCOUNT_ID: "acc",
    } as Env;
    // :08 is a live minute, :07 a quota minute; the same budget carries both.
    await runSampler(e, undefined, at(8), { probes, fetcher: budget.fetch });
    expect(seen).toEqual(["rpc"]);
    expect(budget.remaining).toBe(CRON_EXTERNAL_LIMIT - 3);
    await runSampler(e, undefined, at(7), { probes, fetcher: budget.fetch });
    expect(budget.remaining).toBe(CRON_EXTERNAL_LIMIT - 4); // + the analytics query
  });

  it("the job form counts its own default probes against the budget", async () => {
    const send = vi.fn(async () => {
      throw new Error("offline");
    });
    const budget = new CronBudget(send as unknown as typeof fetch);
    const e = {
      ...on,
      RPC_URL: "https://rpc.test/",
      CRANK_STATUS_URL: "https://crank.test/",
    } as Env;
    await healthSamplerJob.run(e, createExecutionContext(), at(8), budget);
    // rpc signatures, the oracle accounts and the crank page: three subrequests, all failed
    expect(send).toHaveBeenCalledTimes(3);
    expect(budget.remaining).toBe(CRON_EXTERNAL_LIMIT - 3);
    expect(await count("health_samples")).toBe(1);
  });
});

/** A budget whose network is down, so the default probes fail fast instead of resolving DNS. */
const offline = () =>
  new CronBudget((async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch);

describe("runObservedJobs", () => {
  const list = (ran: string[]): Job[] => [
    { name: "fine", run: async () => void ran.push("fine") },
    {
      name: "boom",
      run: async () => {
        ran.push("boom");
        throw new Error("job down");
      },
    },
    { name: "leaderboards", run: async () => void ran.push("leaderboards") },
  ];

  it("both flags off: only the jobs run, nothing is recorded", async () => {
    const ran: string[] = [];
    await runObservedJobs(env, createExecutionContext(), at(0), list(ran), offline());
    expect(ran).toEqual(["fine", "boom", "leaderboards"]);
    expect(await count("job_runs")).toBe(0);
    expect(await count("health_samples")).toBe(0);
  });

  it("records each job's result, runs the sampler first, and counts the flush in the budget", async () => {
    const ran: string[] = [];
    const budget = offline();
    await runObservedJobs(on, createExecutionContext(), at(0), list(ran), budget);
    expect(ran).toEqual(["fine", "boom", "leaderboards"]);
    const rows = await env.DB.prepare(
      "SELECT name, consecutive_failures AS f FROM job_runs ORDER BY name",
    ).all<{ name: string; f: number }>();
    expect(rows.results).toEqual([
      { name: "boom", f: 1 },
      { name: "fine", f: 0 },
      { name: "leaderboards", f: 0 },
    ]);
    expect(await count("health_samples")).toBe(1);
    // sampler: read batch + write batch; flush: one batch
    expect(budget.d1.remaining).toBe(50 - 3);
  });

  it("a job that runs out of the cron budget is a deferral, not a failure", async () => {
    const budget = offline();
    const jobs: Job[] = [
      {
        name: "greedy",
        run: async () => {
          throw new CronBudgetExceeded("D1");
        },
      },
    ];
    await runObservedJobs(on, createExecutionContext(), at(0), jobs, budget);
    expect(await count("job_runs")).toBe(0);
  });

  it("a budget that is already spent does not make the flush throw", async () => {
    const budget = offline();
    const hog: Job = {
      name: "hog",
      run: async (e) => {
        while (budget.d1.remaining > 0) await e.DB.prepare("SELECT 1").first();
      },
    };
    await expect(
      runObservedJobs(on, createExecutionContext(), at(0), [hog], budget),
    ).resolves.toBeUndefined();
    expect(budget.d1.remaining).toBe(0);
  });

  it("load shedding skips a sheddable job and runs the others", async () => {
    const ran: string[] = [];
    await runObservedJobs(
      { ...on, SHED_LEVEL: "2" } as Env,
      createExecutionContext(),
      at(0),
      list(ran),
      offline(),
    );
    expect(ran).toEqual(["fine", "boom"]);
  });
});

describe("observe and rowsToWrite", () => {
  const ok = { name: "a", ok: true, ms: 1 };
  const bad = { name: "b", ok: false, ms: 1, error: "x" };

  it("observe records ok and failure, rethrows, and ignores budget errors", async () => {
    const results: Parameters<typeof rowsToWrite>[0] = [];
    const wrap = (run: () => Promise<void>) =>
      observe({ name: "j", run } as Job, results, env).run(env, createExecutionContext(), 0);
    await wrap(async () => {});
    await expect(
      wrap(async () => {
        throw new Error("boom wallet 4Nd1mYQq9xKqZ2tY7pXKg3uFz8c1bRQe5hTnWj6vLsPa");
      }),
    ).rejects.toThrow("boom");
    await expect(
      wrap(async () => {
        throw new Error("Too many subrequests by single Worker invocation");
      }),
    ).rejects.toThrow();
    await expect(
      wrap(async () => {
        throw new CronBudgetExceeded();
      }),
    ).rejects.toBeInstanceOf(CronBudgetExceeded);
    expect(results.map((r) => r.ok)).toEqual([true, false]);
    expect(results[1]?.error).not.toContain("4Nd1mYQq9xKqZ2tY7pXKg3uFz8c1bRQe5hTnWj6vLsPa");
  });

  it("isBudgetError knows the cron budget's own errors", () => {
    expect(isBudgetError(new CronBudgetExceeded("D1"))).toBe(true);
    expect(isBudgetError(new CronBudgetExceeded())).toBe(true);
    expect(isBudgetError(new Error("nope"))).toBe(false);
  });

  it("writes failures always, the rest on the quarter hours only", () => {
    expect(rowsToWrite([ok, bad], at(7))).toEqual([bad]);
    expect(rowsToWrite([ok, bad], at(15))).toEqual([ok, bad]);
    expect(rowsToWrite([ok], at(7))).toEqual([]);
  });

  it("writes a recovery row the minute after a failure, in the next flush", async () => {
    const { flushJobRuns } = await import("../src/observability/job-runs");
    await flushJobRuns(env, [bad], at(7));
    expect(rowsToWrite([{ ...bad, ok: true }], at(8))).toHaveLength(1);
    await flushJobRuns(env, [{ ...bad, ok: true }], at(8));
    expect(rowsToWrite([{ ...bad, ok: true }], at(9))).toEqual([]);
    const row = await env.DB.prepare("SELECT consecutive_failures AS f FROM job_runs").first<{
      f: number;
    }>();
    expect(row?.f).toBe(0);
  });
});

describe("deadLetterIfSpent", () => {
  it("retries until the third attempt, then writes one redacted row", async () => {
    expect(await deadLetterIfSpent(env, "events", 2, ["a"], new Error("x"))).toBe(false);
    expect(await count("dead_letters")).toBe(0);
    const ids = Array.from({ length: 30 }, (_, i) => `sig:${i}:VaultLocked`);
    const err = new Error("failed for 4Nd1mYQq9xKqZ2tY7pXKg3uFz8c1bRQe5hTnWj6vLsPa");
    expect(await deadLetterIfSpent(env, "events", 3, ids, err)).toBe(true);
    const row = await env.DB.prepare("SELECT * FROM dead_letters").first<{
      queue: string;
      attempts: number;
      event_ids: string;
      error: string;
    }>();
    expect(row?.queue).toBe("events");
    expect(row?.attempts).toBe(3);
    expect(JSON.parse(row?.event_ids ?? "[]")).toHaveLength(20);
    expect(row?.error).not.toContain("4Nd1mYQq9xKqZ2tY7pXKg3uFz8c1bRQe5hTnWj6vLsPa");
  });

  it("when the row cannot be written the message is not given up on", async () => {
    const broken = {
      ...env,
      DB: {
        prepare: () => {
          throw new Error("D1 down");
        },
      },
    } as unknown as Env;
    expect(await deadLetterIfSpent(broken, "events", 3, ["a"], new Error("x"))).toBe(false);
  });
});

describe("handleQueue and the flag", () => {
  const failing = async () => {
    throw new Error("consumer down");
  };
  const message = (attempts: number) => ({
    body: { events: [] },
    attempts,
    ack: vi.fn(),
    retry: vi.fn(),
  });
  const run = async (e: Env, attempts: number) => {
    const msg = message(attempts);
    consumers.push(failing);
    try {
      await handleQueue({ messages: [msg] } as never, e);
    } finally {
      consumers.pop();
    }
    return msg;
  };

  it("flag off: always retry, never a dead letter, even after the last attempt", async () => {
    const msg = await run(env, 3);
    expect(msg.retry).toHaveBeenCalledTimes(1);
    expect(msg.ack).not.toHaveBeenCalled();
    expect(await count("dead_letters")).toBe(0);
  });

  it("flag on: retry before the last attempt, ack with a dead letter on it", async () => {
    const early = await run(on, 1);
    expect(early.retry).toHaveBeenCalledTimes(1);
    const last = await run(on, 3);
    expect(last.ack).toHaveBeenCalledTimes(1);
    expect(last.retry).not.toHaveBeenCalled();
    expect(await count("dead_letters")).toBe(1);
  });
});

describe("sendAlert", () => {
  const change = { key: "overall" as const, state: "down", message: "Safecrack is down" };
  const wallet = "4Nd1mYQq9xKqZ2tY7pXKg3uFz8c1bRQe5hTnWj6vLsPa";

  it("posts to an https webhook and drops an in-app note for each admin", async () => {
    const fetcher = vi.fn(async () => new Response("ok"));
    const e = { ...on, ALERT_WEBHOOK_URL: "https://hook.test/x", ADMIN_WALLETS: wallet } as Env;
    await sendAlert(e, undefined, change, at(1), fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const body = JSON.parse(
      String((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    expect(body.content).toBe("Safecrack: Safecrack is down");
    const note = await env.DB.prepare("SELECT wallet FROM notifications").first<{
      wallet: string;
    }>();
    expect(note?.wallet).toBe(wallet);
  });

  it("skips a webhook that is not https, and a down webhook never throws", async () => {
    const fetcher = vi.fn(async () => {
      throw new Error("webhook down");
    });
    await sendAlert(
      { ...on, ALERT_WEBHOOK_URL: "http://hook.test/x" } as Env,
      undefined,
      change,
      at(1),
      fetcher as unknown as typeof fetch,
    );
    expect(fetcher).not.toHaveBeenCalled();
    await expect(
      sendAlert(
        { ...on, ALERT_WEBHOOK_URL: "https://hook.test/x" } as Env,
        undefined,
        change,
        at(1),
        fetcher as unknown as typeof fetch,
      ),
    ).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("fetchUsage", () => {
  const e = { ...on, CF_ANALYTICS_TOKEN: "tok", CF_ACCOUNT_ID: "acc" } as Env;
  const json = (body: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("with no token it asks nobody", async () => {
    const f = json({});
    expect(await fetchUsage(on, "2027-01-15", f)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it("reads the five numbers out of one answer", async () => {
    const f = json({
      data: {
        viewer: {
          accounts: [
            {
              workers: [{ sum: { requests: 1200 } }],
              d1: [{ sum: { rowsRead: 50, rowsWritten: 7 } }],
              durable: [],
              queues: [{ sum: { billableOperations: 30 } }],
            },
          ],
        },
      },
    });
    expect(await fetchUsage(e, "2027-01-15", f)).toEqual({
      requests: 1200,
      d1_reads: 50,
      d1_writes: 7,
      do_requests: 0,
      queue_ops: 30,
    });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("an HTTP error, GraphQL errors and a thrown fetch all read as unknown (null)", async () => {
    expect(await fetchUsage(e, "2027-01-15", json({}, 500))).toBeNull();
    expect(
      await fetchUsage(e, "2027-01-15", json({ errors: [{ message: "bad field" }] })),
    ).toBeNull();
    const down = vi.fn(async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await fetchUsage(e, "2027-01-15", down)).toBeNull();
  });

  afterEach(() => forgetLevel());
});
