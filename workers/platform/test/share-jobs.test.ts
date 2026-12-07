// sharing-growth: the two cron jobs (referrals, Blink sweep) and the referral XP batch. Each is
// off with its flag, does its work only on its minutes, does a small fixed amount per tick, and
// stays inside the 50 D1 calls a scheduled run gets.
import { createExecutionContext, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { SafecrackEvent } from "@safecrack/shared";
import { CRON_D1_LIMIT, CronBudget } from "../src/lib/cron-budget";
import type { Env } from "../src/lib/env";
import { blinkSweepJob, RESERVATION_SETTLE_SECS } from "../src/share/actions";
import {
  CRON_QUALIFY_ROWS,
  grantReferralXpMany,
  REFERRAL_XP,
  REFERRAL_XP_MAX_GRANTS,
  referralsJob,
} from "../src/share/referrals";
import { randomAddress } from "./helpers";
import { fakeQueue, seedRound, seedTicket } from "./share-helpers";

const now = () => Math.floor(Date.now() / 1000);
/** A scheduled time at `minute` past the hour (the epoch is minute-aligned, so minute % 10 holds). */
const at = (minute: number) => Date.UTC(2026, 0, 1, 0, minute);
const ctx = () => createExecutionContext();

/** An env whose D1 counts every call against one cron invocation's budget. */
function metered(extra: Partial<Env> = {}) {
  const budget = new CronBudget();
  const e = { ...env, ...extra, DB: budget.d1.bind(env.DB) } as Env;
  return { env: e, used: () => CRON_D1_LIMIT - budget.d1.remaining };
}

beforeEach(async () => {
  await env.DB.exec(
    "DELETE FROM referrals; DELETE FROM referral_rewards; DELETE FROM referral_flags; DELETE FROM blink_reservations; DELETE FROM xp_ledger; DELETE FROM player_progress;",
  );
});

/** `n` pending referrals whose referred wallets already have an indexed ticket. */
async function pending(n: number, referrer = randomAddress()) {
  const { address: round } = await seedRound();
  const referred: string[] = [];
  for (let i = 0; i < n; i++) {
    const w = randomAddress();
    referred.push(w);
    await seedTicket(round, w);
    await env.DB.prepare(
      "INSERT INTO referrals (referred, referrer, code, status, first_seen, created_at) VALUES (?, ?, 'ABCD2345', 'pending', ?, ?)",
    )
      .bind(w, referrer, now() - i, now())
      .run();
  }
  return referred;
}

const statuses = async () => {
  const { results } = await env.DB.prepare(
    "SELECT status, COUNT(*) AS n FROM referrals GROUP BY status",
  ).all<{ status: string; n: number }>();
  return Object.fromEntries(results.map((r) => [r.status, r.n]));
};

describe("referralsJob", () => {
  it("does nothing with the referrals flag off", async () => {
    await pending(2);
    const { queue, sent } = fakeQueue();
    await referralsJob.run({ ...env, FEATURE_REFERRALS: "off", EVENTS: queue }, ctx(), at(0));
    expect(await statuses()).toEqual({ pending: 2 });
    expect(sent).toEqual([]);
  });

  it("works only on every tenth minute", async () => {
    await pending(2);
    const { queue } = fakeQueue();
    const on = { ...env, FEATURE_REFERRALS: "on", EVENTS: queue };
    for (const m of [1, 5, 9, 11, 59]) await referralsJob.run(on, ctx(), at(m));
    expect(await statuses()).toEqual({ pending: 2 });
    await referralsJob.run(on, ctx(), at(10));
    expect(await statuses()).toEqual({ qualified: 2 });
  });

  it("qualifies a small batch per tick and stays under the D1 budget", async () => {
    await pending(CRON_QUALIFY_ROWS + 3);
    const { queue, sent } = fakeQueue();
    const m = metered({ FEATURE_REFERRALS: "on", EVENTS: queue });
    await referralsJob.run(m.env, ctx(), at(20));
    expect(await statuses()).toEqual({ qualified: CRON_QUALIFY_ROWS, pending: 3 });
    expect(sent.flatMap((s) => s.events)).toHaveLength(CRON_QUALIFY_ROWS);
    // The comment in jobs.ts promises about 15; the hard limit for a whole tick is 50.
    expect(m.used()).toBeLessThanOrEqual(15);
  });
});

describe("blinkSweepJob", () => {
  const old = () => now() - RESERVATION_SETTLE_SECS - 5;
  async function reserve(n: number, round: string, createdAt = old()) {
    for (let i = 0; i < n; i++)
      await env.DB.prepare(
        "INSERT INTO blink_reservations (round, account, created_at) VALUES (?, ?, ?)",
      )
        .bind(round, randomAddress(), createdAt - i)
        .run();
  }
  const left = async () =>
    (await env.DB.prepare("SELECT COUNT(*) AS n FROM blink_reservations").first<{ n: number }>())
      ?.n;

  it("is due on minute 5 of every ten only", () => {
    const due = [...Array(60).keys()].filter((m) => blinkSweepJob.due?.(m));
    expect(due).toEqual([5, 15, 25, 35, 45, 55]);
  });

  it("does nothing with Blink buying off", async () => {
    const { address: round } = await seedRound();
    await reserve(3, round);
    await blinkSweepJob.run({ ...env, FEATURE_BLINK_BUY: "off" }, ctx(), at(5));
    expect(await left()).toBe(3);
  });

  it("settles at most five reservations a tick, and not the ones still in flight", async () => {
    const { address: round } = await seedRound();
    await reserve(8, round);
    await reserve(2, round, now());
    const m = metered({ FEATURE_BLINK_BUY: "on" });
    await blinkSweepJob.run(m.env, ctx(), at(5));
    expect(await left()).toBe(5);
    // One read for the batch, then one delete per settled row.
    expect(m.used()).toBe(6);
    await blinkSweepJob.run({ ...env, FEATURE_BLINK_BUY: "on" }, ctx(), at(15));
    expect(await left()).toBe(2);
  });
});

describe("grantReferralXpMany", () => {
  const event = (referrer: string, referred: string): SafecrackEvent => ({
    id: `referral:${referred}`,
    type: "ReferralQualified",
    version: 1,
    occurredAt: new Date().toISOString(),
    source: "app",
    data: { referrer, referred, code: "ABCD2345", campaign: null, ticket: randomAddress() },
  });
  const xp = async (wallet: string) =>
    (
      await env.DB.prepare("SELECT COUNT(*) AS n FROM xp_ledger WHERE wallet = ?")
        .bind(wallet)
        .first<{ n: number }>()
    )?.n;

  it("pays twenty events from several referrers in three D1 calls", async () => {
    const [a, b] = [randomAddress(), randomAddress()];
    for (const w of [a, b])
      await env.DB.prepare(
        "INSERT INTO player_progress (wallet, rules_version, state, updated_at) VALUES (?, 1, '{}', 0)",
      )
        .bind(w)
        .run();
    const events = Array.from({ length: 20 }, (_, i) => event(i < 12 ? a : b, randomAddress()));
    const m = metered();
    expect(await grantReferralXpMany(m.env, events)).toBe(20);
    expect(m.used()).toBeLessThanOrEqual(3);
    expect(m.used()).toBeLessThan(50);
    expect(await xp(a)).toBe(12);
    expect(await xp(b)).toBe(8);
    const totals = await env.DB.prepare("SELECT xp_total FROM player_progress WHERE wallet = ?")
      .bind(a)
      .first<{ xp_total: number }>();
    expect(totals?.xp_total).toBe(12 * REFERRAL_XP);
    // A redelivery of the same list changes nothing and costs only the batch.
    const again = metered();
    expect(await grantReferralXpMany(again.env, events)).toBe(0);
    expect(again.used()).toBe(1);
    expect(await xp(a)).toBe(12);
  });

  it("stops paying one referrer after the cap, inside the same batch", async () => {
    const a = randomAddress();
    const events = Array.from({ length: REFERRAL_XP_MAX_GRANTS + 3 }, () =>
      event(a, randomAddress()),
    );
    expect(await grantReferralXpMany(env, events)).toBe(REFERRAL_XP_MAX_GRANTS);
    expect(await xp(a)).toBe(REFERRAL_XP_MAX_GRANTS);
  });
});
