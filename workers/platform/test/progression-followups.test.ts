// Evaluator follow-ups from the PR #19 merge: no refold when the saved state already holds a
// round, a ticket without an owner stops being retried after a day, and a heavy wallet's full
// refold is spread over ticks.
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { findDirtyRounds, MAX_FULL_STMTS } from "../src/progression/evaluate";
import { randomAddress } from "./helpers";
import {
  at,
  progressionSnapshot,
  resetAll,
  runUntilIdle,
  seedRound,
  tick,
} from "./progression-helpers";

beforeEach(resetAll);

const NOW = at("2026-12-20T12:00:00Z");
const W = randomAddress();
const V = randomAddress();

describe("a round the saved state already holds", () => {
  it("is counted done without a full refold", async () => {
    const old = await seedRound(at("2026-12-07T10:00:00Z"), [
      { owner: W, score: 4 },
      { owner: V, score: 2 },
    ]);
    await seedRound(at("2026-12-08T10:00:00Z"), [
      { owner: W, score: 5 },
      { owner: V, score: 1 },
    ]);
    await runUntilIdle(NOW);
    const want = await progressionSnapshot();

    // The crawl meets the old round again (never marked as evaluated): nothing to fold.
    await env.DB.prepare("DELETE FROM progression_rounds WHERE round = ?").bind(old).run();
    const res = await tick(NOW);
    expect(res.done.has(old)).toBe(true);
    expect(res.full).toBe(0);
    expect(await progressionSnapshot()).toEqual(want);
  });

  it("still refolds when a round the state never saw arrives late", async () => {
    await seedRound(at("2026-12-08T10:00:00Z"), [
      { owner: W, score: 5 },
      { owner: V, score: 1 },
    ]);
    await runUntilIdle(NOW);
    const late = await seedRound(at("2026-12-07T10:00:00Z"), [
      { owner: W, score: 4 },
      { owner: V, score: 2 },
    ]);
    const res = await tick(NOW);
    expect(res.done.has(late)).toBe(true);
    expect(res.full).toBeGreaterThan(0);
    const state = await env.DB.prepare("SELECT rounds FROM player_progress WHERE wallet = ?")
      .bind(W)
      .first<{ rounds: number }>();
    expect(state?.rounds).toBe(2);
  });
});

describe("a ticket whose owner never shows up", () => {
  it("is retried for a day, then left alone", async () => {
    const time = at("2026-12-20T10:00:00Z");
    const round = await seedRound(time, [
      { owner: W, score: 3 },
      { owner: V, score: 3 },
      { owner: null, picks: null },
    ]);
    await tick(time + 60);
    const pending = await env.DB.prepare("SELECT pending FROM progression_rounds WHERE round = ?")
      .bind(round)
      .first<{ pending: number }>();
    expect(pending?.pending).toBe(1);

    const dirtyAt = async (now: number) =>
      (await findDirtyRounds(env.DB, now)).rounds.some((r) => r.address === round);
    expect(await dirtyAt(time + 120)).toBe(false); // too soon
    expect(await dirtyAt(time + 1800)).toBe(true); // retried
    expect(await dirtyAt(time + 2 * 86_400)).toBe(false); // given up
  });
});

describe("a heavy wallet", () => {
  it("is refolded over several ticks, each writing a bounded part", async () => {
    // 12 days of 20 tickets each: more ledger rows than one tick may write.
    for (let d = 0; d < 12; d++)
      await seedRound(
        at("2026-12-01T10:00:00Z") + d * 86_400,
        Array.from({ length: 20 }, () => ({ owner: W, score: 3 })),
      );
    await runUntilIdle(NOW);
    const want = await progressionSnapshot();
    const total =
      (
        await env.DB.prepare("SELECT COUNT(*) AS n FROM xp_ledger WHERE wallet = ?")
          .bind(W)
          .first<{ n: number }>()
      )?.n ?? 0;
    expect(total).toBeGreaterThan(MAX_FULL_STMTS);

    // A rules bump with every derived row lost: the whole history has to be written again.
    await env.DB.batch([
      env.DB.prepare("UPDATE player_progress SET rules_version = 0"),
      env.DB.prepare("DELETE FROM xp_ledger"),
      env.DB.prepare("DELETE FROM achievements_earned"),
      env.DB.prepare("DELETE FROM progression_periods"),
      env.DB.prepare("DELETE FROM progression_rounds"),
      env.DB.prepare("DELETE FROM progression_cursor"),
    ]);
    let before = 0;
    let ticks = 0;
    for (; ticks < 40; ticks++) {
      await tick(NOW);
      const now =
        (
          await env.DB.prepare("SELECT COUNT(*) AS n FROM xp_ledger WHERE wallet = ?")
            .bind(W)
            .first<{ n: number }>()
        )?.n ?? 0;
      expect(now - before).toBeLessThanOrEqual(MAX_FULL_STMTS);
      before = now;
      const left = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM player_progress WHERE rules_version = 0",
      ).first<{ n: number }>();
      if (!left?.n) break;
    }
    expect(ticks).toBeGreaterThanOrEqual(1); // the second tick was needed
    await runUntilIdle(NOW);
    expect(await progressionSnapshot()).toEqual(want);
  });
});
