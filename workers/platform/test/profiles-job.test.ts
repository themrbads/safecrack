// The stats cron job: nothing runs with the feature off, and a tick stays inside its D1 budget.
import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { statsRollupJob } from "../src/profiles/job";

/** Count every D1 round trip a tick makes (a batch is one call). */
function counting() {
  let calls = 0;
  const db = new Proxy(env.DB, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key === "prepare" || key === "batch" || key === "exec") {
        return (...args: unknown[]) => {
          if (key !== "prepare") calls += 1;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { db: db as unknown as D1Database, calls: () => calls };
}

const at = (minute: number) => Date.UTC(2026, 11, 7, 10, minute);

describe("statsRollupJob", () => {
  it("does no database work with the feature off, or off its minute", async () => {
    const off = counting();
    await statsRollupJob.run(
      { ...env, DB: off.db, FEATURE_PROFILES: "off" },
      createExecutionContext(),
      at(4),
    );
    const unset = counting();
    await statsRollupJob.run(
      { ...env, DB: unset.db, FEATURE_PROFILES: undefined },
      createExecutionContext(),
      at(4),
    );
    const wrongMinute = counting();
    await statsRollupJob.run(
      { ...env, DB: wrongMinute.db, FEATURE_PROFILES: "on" },
      createExecutionContext(),
      at(5),
    );
    expect([off.calls(), unset.calls(), wrongMinute.calls()]).toEqual([0, 0, 0]);
  });

  it("makes a bounded number of D1 calls on its minute, even on the catch-up tick", async () => {
    for (const minute of [4, 9, 14, 19]) {
      const run = counting();
      await statsRollupJob.run(
        { ...env, DB: run.db, FEATURE_PROFILES: "on" },
        createExecutionContext(),
        at(minute),
      );
      expect(run.calls()).toBeLessThanOrEqual(20);
    }
  });
});
