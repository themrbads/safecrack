// Evaluator guards from the PR #19 review: a strict budget per tick, a backfill that doesn't skip
// rounds, unsettled results that wait, and pools or rounds that can't be farmed for XP.
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { MAX_FULL, MAX_WALLETS } from "../src/progression/evaluate";
import { randomAddress } from "./helpers";
import {
  at,
  countingDb,
  progressionSnapshot,
  resetAll,
  runUntilIdle,
  seedRound,
  tick,
  wipeProgression,
} from "./progression-helpers";

beforeEach(resetAll);

const NOW = at("2026-12-20T12:00:00Z");
const A = randomAddress();
const B = randomAddress();

const ledgerFor = async (wallet: string) =>
  (
    await env.DB.prepare("SELECT COUNT(*) AS n FROM xp_ledger WHERE wallet = ?")
      .bind(wallet)
      .first<{ n: number }>()
  )?.n ?? 0;

describe("budget per tick", () => {
  it("many wallets needing a full refold take several ticks, each under 30 D1 calls", async () => {
    const players = Array.from({ length: 14 }, () => randomAddress());
    for (let r = 0; r < 3; r++)
      await seedRound(
        at("2026-12-07T10:00:00Z") + r * 900,
        players.map((owner, i) => ({ owner, score: (i + r) % 6 })),
      );
    await runUntilIdle(NOW);
    const want = await progressionSnapshot();

    // A rules bump: every wallet needs a full refold, and every round is looked at again.
    await env.DB.batch([
      env.DB.prepare("UPDATE player_progress SET rules_version = 0"),
      env.DB.prepare("DELETE FROM progression_rounds"),
      env.DB.prepare("DELETE FROM progression_cursor"),
    ]);
    let ticks = 0;
    let busiest = 0;
    for (; ticks < 60; ticks++) {
      const { db, calls } = countingDb();
      const res = await tick(NOW, db);
      busiest = Math.max(busiest, calls());
      expect(res.full).toBeLessThanOrEqual(MAX_FULL);
      expect(res.wallets).toBeLessThanOrEqual(MAX_WALLETS);
      if (!res.rounds) break;
    }
    expect(busiest).toBeLessThanOrEqual(30);
    expect(ticks).toBeGreaterThan(3); // it really did spread over several ticks
    expect(ticks).toBeLessThan(60);
    expect(await progressionSnapshot()).toEqual(want);
  });

  it("a round bigger than the wallet cap is finished over two ticks, none skipped", async () => {
    const players = Array.from({ length: MAX_WALLETS + 10 }, () => randomAddress());
    const round = await seedRound(
      at("2026-12-07T10:00:00Z"),
      players.map((owner) => ({ owner, score: 3 })),
    );
    const first = await tick(NOW);
    expect(first.done.has(round)).toBe(false);
    const mark = await env.DB.prepare(
      "SELECT fingerprint, wip FROM progression_rounds WHERE round = ?",
    )
      .bind(round)
      .first<{ fingerprint: string | null; wip: string | null }>();
    expect(mark).toMatchObject({ fingerprint: null });
    expect(mark?.wip).not.toBeNull();
    await runUntilIdle(NOW);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM player_progress").first<{
      n: number;
    }>();
    expect(n?.n).toBe(players.length);
    const again = await tick(NOW);
    expect(again.rounds).toBe(0);
  });
});

describe("backfill", () => {
  it("evaluates every old round (the cursor moves only past rounds that are done)", async () => {
    const rounds: string[] = [];
    for (let i = 0; i < 70; i++)
      rounds.push(
        await seedRound(at("2026-11-30T08:00:00Z") + i * 900, [{ owner: A, score: i % 6 }]),
      );
    for (let i = 0; i < 80; i++) {
      await tick(NOW);
      const left = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM progression_rounds WHERE fingerprint IS NOT NULL",
      ).first<{ n: number }>();
      if (left?.n === rounds.length) break;
    }
    const done = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM progression_rounds WHERE fingerprint IS NOT NULL",
    ).first<{ n: number }>();
    expect(done?.n).toBe(rounds.length);
    // Same as playing it live in order.
    const backfilled = await progressionSnapshot();
    await wipeProgression();
    await runUntilIdle(NOW);
    expect(await progressionSnapshot()).toEqual(backfilled);
  });

  it("a live round is done in the first tick even behind an old backlog", async () => {
    for (let i = 0; i < 40; i++)
      await seedRound(at("2026-11-30T08:00:00Z") + i * 900, [{ owner: A, score: 3 }]);
    const live = await seedRound(NOW - 1200, [{ owner: B, score: 4 }]);
    const res = await tick(NOW);
    expect(res.done.has(live)).toBe(true);
  });
});

describe("unsettled results", () => {
  it("a settle without its result waits, then counts once the result is indexed", async () => {
    const round = await seedRound(at("2026-12-07T10:00:00Z"), [{ owner: A, score: 4 }], {
      nullMask: true,
    });
    await runUntilIdle(NOW);
    expect(await ledgerFor(A)).toBe(0);
    expect(
      await env.DB.prepare("SELECT 1 AS x FROM progression_rounds WHERE round = ?")
        .bind(round)
        .first(),
    ).toBeNull();
    await env.DB.prepare("UPDATE rounds SET result_mask = 22, has_result = 1 WHERE address = ?")
      .bind(round)
      .run();
    await runUntilIdle(NOW);
    expect(await ledgerFor(A)).toBeGreaterThan(0);
  });

  it("a changed result is folded again", async () => {
    const round = await seedRound(at("2026-12-07T10:00:00Z"), [{ owner: A, score: 5 }]);
    await runUntilIdle(NOW);
    const before = await progressionSnapshot();
    await env.DB.prepare("UPDATE rounds SET result_mask = 1 WHERE address = ?").bind(round).run();
    await runUntilIdle(NOW);
    expect(await progressionSnapshot()).not.toEqual(before);
  });
});

describe("rounds that don't count", () => {
  it("a pool that isn't deployed earns nothing", async () => {
    await seedRound(
      at("2026-12-07T10:00:00Z"),
      [
        { owner: A, score: 5 },
        { owner: B, score: 5 },
      ],
      {
        pool: randomAddress(),
      },
    );
    await runUntilIdle(NOW);
    expect(await ledgerFor(A)).toBe(0);
  });

  it("a round with one player earns nothing; with two it does", async () => {
    await seedRound(
      at("2026-12-07T10:00:00Z"),
      [
        { owner: A, score: 5 },
        { owner: A, score: 4 },
      ],
      { solo: true },
    );
    await runUntilIdle(NOW);
    expect(await ledgerFor(A)).toBe(0);
    await seedRound(at("2026-12-07T10:15:00Z"), [
      { owner: A, score: 5 },
      { owner: B, score: 1 },
    ]);
    await runUntilIdle(NOW);
    expect(await ledgerFor(A)).toBeGreaterThan(0);
  });

  it("a pool with a token stake earns nothing", async () => {
    await env.DB.prepare("UPDATE pools SET stake = 1000").run();
    await seedRound(at("2026-12-07T10:00:00Z"), [
      { owner: A, score: 5 },
      { owner: B, score: 1 },
    ]);
    await runUntilIdle(NOW);
    expect(await ledgerFor(A)).toBe(0);
  });
});
