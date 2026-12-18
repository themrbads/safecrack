// The stats cron job: nothing runs with the feature off, and a tick stays inside its D1 budget.
import { createExecutionContext, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { applyTransactions } from "../src/indexer/apply";
import { decodeTransaction } from "../src/indexer/decode";
import { CRON_D1_LIMIT, CronBudget, CronBudgetExceeded } from "../src/lib/cron-budget";
import { statsRollupJob } from "../src/profiles/job";
import { drain, STATS_TABLES } from "../src/profiles/rollup";
import { resetDb, TXS } from "./indexer-helpers";

/** Count every D1 call a tick makes (a batch is one), the way the cron budget does. */
function counting() {
  const budget = new CronBudget();
  return {
    budget,
    db: budget.d1.bind(env.DB),
    calls: () => CRON_D1_LIMIT - budget.d1.remaining,
  };
}

// A settled vault from the recorded devnet transactions, with five tickets.
const SETTLED = "21CiKurG34GoN1KtRw6wYweTeUMX8n4NRY3StCLszNTA";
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
      expect(run.calls()).toBeLessThanOrEqual(8);
    }
  });

  it("defers without touching D1 when the tick has no room, and is due and caught up on its minute", async () => {
    expect([0, 4, 9, 14].map((m) => statsRollupJob.due?.(m))).toEqual([false, true, true, true]);
    expect(statsRollupJob.catchUp?.(10)).toBe(false);
    expect(statsRollupJob.catchUp?.(14)).toBe(true);
    const run = counting();
    const { budget } = run;
    // Leave 9 of the 50 calls: below the reserve of 10.
    for (let i = 0; i < 41; i++) await run.db.prepare("SELECT 1").first();
    const before = run.calls();
    await expect(
      statsRollupJob.run(
        { ...env, DB: run.db, FEATURE_PROFILES: "on" },
        createExecutionContext(),
        at(4),
        budget,
      ),
    ).rejects.toBeInstanceOf(CronBudgetExceeded);
    expect(run.calls()).toBe(before);
  });

  it("stays within its reserve on a tick with a touched vault and a pending refold", async () => {
    await resetDb();
    await env.DB.batch(STATS_TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
    await applyTransactions(
      env.DB,
      TXS.map((t) => decodeTransaction(t)),
      "backfill",
    );
    const now = Math.floor(at(4) / 1000);
    await drain(env.DB, now);
    const wallet = "refold-wallet";
    const round = await env.DB.prepare("SELECT address, pool FROM rounds WHERE address = ?")
      .bind(SETTLED)
      .first<{ address: string; pool: string }>();
    expect(round).not.toBeNull();
    await env.DB.batch([
      // A vault queued again with every ticket already counted: it is read but yields no facts.
      env.DB.prepare("UPDATE stats_rounds SET pending = 1 WHERE round = ?").bind(round?.address),
      env.DB.prepare(`INSERT INTO stats_tickets
        (ticket, wallet, round, pool, mode, lock_ts, settled_at, void, picks,
         result_mask, assets, payout, created_at)
        VALUES ('refold-t', ?, 'refold-vault', ?, 'classic', ?, ?, 0, 31, 31, 'SOL,SOL,SOL,SOL,SOL', 0, 1)`).bind(
        wallet,
        round?.pool,
        now - 100,
        now - 100,
      ),
      env.DB.prepare(`INSERT INTO stats_refolds (wallet, last_lock, last_round, totals, version, updated_at)
        VALUES (?, NULL, NULL, NULL, 1, ?)`).bind(wallet, now),
    ]);
    const run = counting();
    // minute 9 is the catch-up pass, so the pending vault is looked up too.
    await statsRollupJob.run(
      { ...env, DB: run.db, FEATURE_PROFILES: "on" },
      createExecutionContext(),
      at(9),
      run.budget,
    );
    expect(run.calls()).toBeGreaterThanOrEqual(9);
    expect(run.calls()).toBeLessThanOrEqual(10);
    expect(
      await env.DB.prepare("SELECT 1 FROM stats_refolds WHERE wallet = ?").bind(wallet).first(),
    ).toBeNull();
  });
});
