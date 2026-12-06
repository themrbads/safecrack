// Progression against D1: the evaluator (rebuild = incremental, replay, out of order, crash
// halfway) and the API (flag, sessions, claims).
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { dailyKey, questInstanceId, questSet, weeklyKey } from "@safecrack/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { evaluateRounds, findDirtyRounds } from "../src/progression/evaluate";
import { ingestExternalEvent } from "../src/progression/external";
import { setLinkedTailsForTests } from "../src/progression/linked";
import { api, BASE, errorOf, randomAddress } from "./helpers";
import {
  at,
  progressionSnapshot,
  resetAll,
  runUntilIdle,
  seedRound,
  sessionFor,
  wipeProgression,
} from "./progression-helpers";

beforeEach(resetAll);
afterEach(() => {
  setLinkedTailsForTests();
  vi.restoreAllMocks();
});

const A = randomAddress();
const B = randomAddress();
const C = randomAddress();
const NOW = at("2026-12-20T12:00:00Z");

/** Ten days of play for three wallets, including a voided round and a missed day. */
async function seedHistory(): Promise<string[]> {
  const rounds: string[] = [];
  for (let d = 0; d < 10; d++) {
    if (d === 4) continue; // nobody plays day 4
    for (let r = 0; r < 4; r++) {
      const t = at("2026-12-07T08:00:00Z") + d * 86_400 + r * 900;
      const state = d === 2 && r === 1 ? 2 : 1;
      rounds.push(
        await seedRound(
          t,
          [
            { owner: A, score: (d + r) % 6 },
            { owner: A, score: 5 - ((d + r) % 3) },
            { owner: B, score: r % 2 ? 4 : 2 },
            ...(d % 2 ? [{ owner: C, score: 3 }] : []),
          ],
          { state },
        ),
      );
    }
  }
  return rounds;
}

describe("evaluator", () => {
  it("rebuilding from empty gives identical rows to the minute-by-minute run", async () => {
    // Incremental: rounds appear one day at a time, the cron runs in between.
    for (let d = 0; d < 10; d++) {
      if (d === 4) continue;
      for (let r = 0; r < 4; r++) {
        const t = at("2026-12-07T08:00:00Z") + d * 86_400 + r * 900;
        await seedRound(
          t,
          [
            { owner: A, score: (d + r) % 6 },
            { owner: A, score: 5 - ((d + r) % 3) },
            { owner: B, score: r % 2 ? 4 : 2 },
            ...(d % 2 ? [{ owner: C, score: 3 }] : []),
          ],
          { state: d === 2 && r === 1 ? 2 : 1 },
        );
      }
      await runUntilIdle(at("2026-12-07T09:30:00Z") + d * 86_400);
    }
    const live = await progressionSnapshot();
    expect(live.player_progress).toHaveLength(3);
    expect(live.xp_ledger.length).toBeGreaterThan(50);
    expect(live.achievements_earned.length).toBeGreaterThan(3);

    await wipeProgression();
    await runUntilIdle(NOW);
    expect(await progressionSnapshot()).toEqual(live);
  });

  it("replaying the last day twice changes nothing", async () => {
    const rounds = await seedHistory();
    await runUntilIdle(NOW);
    const before = await progressionSnapshot();
    const lastDay = rounds.slice(-4);
    for (let i = 0; i < 2; i++) {
      await env.DB.prepare(
        `DELETE FROM progression_rounds WHERE round IN (${lastDay.map(() => "?").join(",")})`,
      )
        .bind(...lastDay)
        .run();
      await runUntilIdle(NOW);
      expect(await progressionSnapshot()).toEqual(before);
    }
  });

  it("a round found late by the backfill (older than the watermark) refolds the wallet", async () => {
    await seedHistory();
    await runUntilIdle(NOW);
    // An older round appears afterwards, the way a backward backfill finds it.
    await seedRound(at("2026-12-06T10:00:00Z"), [{ owner: A, score: 5 }]);
    await runUntilIdle(NOW);
    const afterLate = await progressionSnapshot();
    await wipeProgression();
    await runUntilIdle(NOW);
    expect(await progressionSnapshot()).toEqual(afterLate);
  });

  it("a ticket whose entry arrives after the settle is picked up when it does", async () => {
    const round = await seedRound(at("2026-12-07T10:00:00Z"), [
      { owner: A, score: 4 },
      { owner: null, picks: null },
    ]);
    await runUntilIdle(at("2026-12-07T10:05:00Z"));
    const pending = await env.DB.prepare("SELECT pending FROM progression_rounds WHERE round = ?")
      .bind(round)
      .first();
    expect(pending).toEqual({ pending: 1 });
    // The enter instruction gets indexed: owner and picks fill in.
    await env.DB.prepare(
      "UPDATE tickets SET owner = ?, picks = 31, entry_slot = 1 WHERE round = ? AND owner IS NULL",
    )
      .bind(B, round)
      .run();
    await runUntilIdle(at("2026-12-07T10:20:00Z")); // past the pending retry delay
    const b = await env.DB.prepare("SELECT rounds FROM player_progress WHERE wallet = ?")
      .bind(B)
      .first();
    expect(b).toEqual({ rounds: 1 });
  });

  it("a crash halfway through the writes resumes to the same result", async () => {
    await seedHistory();
    await runUntilIdle(NOW);
    const clean = await progressionSnapshot();
    await wipeProgression();

    // Make one tick's batch apply only its first half, then fail (worse than D1's real
    // all-or-nothing batch).
    const realBatch = env.DB.batch.bind(env.DB);
    let crashed = false;
    vi.spyOn(env.DB, "batch").mockImplementation(async (stmts) => {
      if (!crashed && stmts.length > 10) {
        crashed = true;
        await realBatch(stmts.slice(0, Math.floor(stmts.length / 2)));
        throw new Error("worker killed");
      }
      return realBatch(stmts);
    });
    await expect(
      evaluateRounds(env.DB, (await findDirtyRounds(env.DB, NOW)).rounds, NOW),
    ).rejects.toThrow("worker killed");
    expect(crashed).toBe(true);
    await runUntilIdle(NOW);
    expect(await progressionSnapshot()).toEqual(clean);
  });

  it("tailing a linked wallet earns nothing; a normal tail still counts", async () => {
    setLinkedTailsForTests(
      async (_db, pairs) => new Set(pairs.filter(([, p]) => p === B).map(([t, p]) => `${t}:${p}`)),
    );
    await seedRound(at("2026-12-07T10:00:00Z"), [
      { owner: A, score: 5, poster: B }, // A tails its own second wallet B
      { owner: C, score: 5, poster: B }, // C is linked too in this test
    ]);
    await seedRound(at("2026-12-07T10:15:00Z"), [{ owner: A, score: 2, poster: randomAddress() }]);
    await runUntilIdle(at("2026-12-07T11:00:00Z"));
    const a = await env.DB.prepare("SELECT rounds, correct FROM player_progress WHERE wallet = ?")
      .bind(A)
      .first();
    expect(a).toEqual({ rounds: 1, correct: 2 });
    expect(
      await env.DB.prepare("SELECT * FROM player_progress WHERE wallet = ?").bind(C).first(),
    ).toBeNull();
  });

  it("a 30-player round costs about 10 D1 rows written per player (budget check)", async () => {
    const players = Array.from({ length: 30 }, () => randomAddress());
    // A first round so every player has saved state, then measure a normal second round.
    await seedRound(
      at("2026-12-07T10:00:00Z"),
      players.map((owner) => ({ owner, score: 3 })),
    );
    await runUntilIdle(at("2026-12-07T10:05:00Z"));
    await seedRound(
      at("2026-12-07T10:15:00Z"),
      players.map((owner, i) => ({ owner, score: i % 6 })),
    );
    const realBatch = env.DB.batch.bind(env.DB);
    let written = 0;
    let read = 0;
    vi.spyOn(env.DB, "batch").mockImplementation(async (stmts) => {
      const res = await realBatch(stmts);
      for (const r of res) {
        written += r.meta.rows_written ?? 0;
        read += r.meta.rows_read ?? 0;
      }
      return res;
    });
    const res = await evaluateRounds(
      env.DB,
      (await findDirtyRounds(env.DB, at("2026-12-07T10:20:00Z"))).rounds,
      at("2026-12-07T10:20:00Z"),
    );
    expect(res).toMatchObject({ rounds: 1, wallets: 30, full: 0 });
    // Measured 312 written (index writes included) and 125 read: ~30k writes for a day of
    // 30-player rounds every 15 minutes, under the 100k free limit.
    expect(written).toBeLessThan(30 * 12);
    expect(read).toBeLessThan(30 * 10);
  });

  it("does nothing with the flag off", async () => {
    await seedRound(at("2026-12-07T10:00:00Z"), [{ owner: A, score: 4 }]);
    const { progressionTick } = await import("../src/progression/evaluate");
    expect(await progressionTick({ ...env, FEATURE_PROGRESSION: "off" }, Date.now())).toBeNull();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM xp_ledger").first()).toEqual({ n: 0 });
  });
});

describe("API", () => {
  const today = () => Math.floor(Date.now() / 1000);

  /** Six perfect rounds today for `wallet`, folded: today's daily quests that can be done are. */
  async function playToday(wallet: string) {
    const start = Math.floor(today() / 86_400) * 86_400 + 60;
    for (let i = 0; i < 6; i++) await seedRound(start + i * 60, [{ owner: wallet, score: 5 }]);
    await runUntilIdle(today());
  }

  it("all routes 404 with FEATURE_PROGRESSION off", async () => {
    for (const path of [
      "/api/v1/progress/me",
      `/api/v1/progress/${A}`,
      "/api/v1/quests",
      "/api/v1/achievements",
      "/api/v1/feed/me",
      "/api/v1/streaks/me",
    ]) {
      const ctx = createExecutionContext();
      const res = await worker.fetch(
        new Request(`${BASE}${path}`) as never,
        { ...env, FEATURE_PROGRESSION: "off" },
        ctx,
      );
      await waitOnExecutionContext(ctx);
      expect(res.status, path).toBe(404);
    }
  });

  it("/progress/me needs a session; /progress/:wallet is public", async () => {
    expect((await api("/api/v1/progress/me")).status).toBe(401);
    await playToday(A);
    const pub = (await (await api(`/api/v1/progress/${A}`)).json()) as {
      level: { level: number };
      totals: { rounds: number };
      achievements: unknown[];
    };
    expect(pub.totals.rounds).toBe(6);
    expect(pub.level.level).toBeGreaterThan(1);
    expect(pub.achievements.length).toBeGreaterThan(0);
    const me = await api("/api/v1/progress/me", { cookie: await sessionFor(A) });
    expect(me.status).toBe(200);
    expect(
      ((await me.json()) as { streaks: { day: { playedToday: boolean } } }).streaks.day.playedToday,
    ).toBe(true);
    expect((await api("/api/v1/progress/not-a-wallet")).status).toBe(400);
  });

  it("claims a finished quest once; twice is safe; unfinished is 409; someone else's is 403", async () => {
    await playToday(A);
    const cookie = await sessionFor(A);
    const quests = (await (await api("/api/v1/quests", { cookie })).json()) as {
      daily: { quests: { id: string; questId: string; state: string; xp: number }[] };
      weekly: { quests: { id: string; state: string }[] };
    };
    const done = quests.daily.quests.find((q) => q.state === "done");
    expect(done, JSON.stringify(quests.daily.quests)).toBeDefined();
    const before = (await (await api("/api/v1/progress/me", { cookie })).json()) as {
      xp: { total: number };
    };

    const first = await api(`/api/v1/quests/${done?.id}/claim`, { cookie, method: "POST" });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      claimed: true,
      alreadyClaimed: false,
      xp: done?.xp,
    });
    const second = await api(`/api/v1/quests/${done?.id}/claim`, { cookie, method: "POST" });
    expect(await second.json()).toMatchObject({ claimed: true, alreadyClaimed: true });
    const after = (await (await api("/api/v1/progress/me", { cookie })).json()) as {
      xp: { total: number; fromQuests: number };
    };
    expect(after.xp.total).toBe(before.xp.total + (done?.xp ?? 0));
    expect(after.xp.fromQuests).toBe(done?.xp);

    // The claim survives a full rebuild (claims aren't derived).
    await env.DB.prepare("UPDATE player_progress SET rules_version = 0").run();
    await env.DB.prepare("DELETE FROM progression_rounds").run();
    await runUntilIdle(today());
    const rebuilt = (await (await api("/api/v1/progress/me", { cookie })).json()) as {
      xp: { total: number };
    };
    expect(rebuilt.xp.total).toBe(after.xp.total);

    const list = (await (await api("/api/v1/quests", { cookie })).json()) as typeof quests;
    expect(list.daily.quests.find((q) => q.id === done?.id)?.state).toBe("claimed");

    // A weekly quest that isn't done yet: 409.
    const open = list.weekly.quests.find((q) => q.state === "active" || q.state === "locked");
    if (open) {
      const res = await api(`/api/v1/quests/${open.id}/claim`, { cookie, method: "POST" });
      expect(res.status).toBe(409);
      expect((await errorOf(res)).code).toBe("conflict");
    }
    // A daily quest from a set that has no row for this wallet: 409 too.
    const other = questSet(dailyKey(today()))[0]?.id as string;
    const fresh = await sessionFor(C);
    const res409 = await api(
      `/api/v1/quests/${questInstanceId(C, dailyKey(today()), other)}/claim`,
      { cookie: fresh, method: "POST" },
    );
    expect(res409.status).toBe(409);

    // Someone else's quest: 403.
    const res403 = await api(`/api/v1/quests/${done?.id}/claim`, { cookie: fresh, method: "POST" });
    expect(res403.status).toBe(403);
    // Not signed in: 401. Unknown id: 400. A quest not in that day's set: 404.
    expect((await api(`/api/v1/quests/${done?.id}/claim`, { method: "POST" })).status).toBe(401);
    expect((await api("/api/v1/quests/nope/claim", { cookie, method: "POST" })).status).toBe(400);
    const notInSet = ["run-5", "play-3", "rounds-6", "beat-best"].find(
      (id) => !questSet(dailyKey(today())).some((q) => q.id === id),
    ) as string;
    expect(
      (
        await api(`/api/v1/quests/${questInstanceId(A, dailyKey(today()), notInSet)}/claim`, {
          cookie,
          method: "POST",
        })
      ).status,
    ).toBe(404);
  });

  it("a hidden wallet or private profile is a 404 by address, except to its owner", async () => {
    const insert = (wallet: string, wv: string, pv: string) =>
      env.DB.prepare(
        `INSERT INTO profiles (wallet, wallet_visibility, profile_visibility, created_at, updated_at)
         VALUES (?, ?, ?, 1, 1)`,
      )
        .bind(wallet, wv, pv)
        .run();
    const hidden = randomAddress();
    const priv = randomAddress();
    const open = randomAddress();
    await insert(hidden, "hidden", "public");
    await insert(priv, "public", "private");
    await insert(open, "public", "public");
    for (const w of [hidden, priv, open])
      await seedRound(at("2026-12-07T10:00:00Z"), [{ owner: w, score: 4 }]);
    await runUntilIdle(NOW);
    for (const w of [hidden, priv]) {
      for (const path of [
        `/api/v1/progress/${w}`,
        `/api/v1/quests?wallet=${w}`,
        `/api/v1/achievements?wallet=${w}`,
      ]) {
        const res = await api(path);
        expect(res.status, path).toBe(404);
        expect(await res.text(), path).not.toContain(w);
      }
      // The owner still sees it, by address or as /me.
      const cookie = await sessionFor(w);
      expect((await api(`/api/v1/progress/${w}`, { cookie })).status).toBe(200);
      expect((await api(`/api/v1/progress/me`, { cookie })).status).toBe(200);
      expect((await api(`/api/v1/quests?wallet=${w}`, { cookie })).status).toBe(200);
    }
    // Someone else's session doesn't help.
    const stranger = await sessionFor(randomAddress());
    expect((await api(`/api/v1/progress/${hidden}`, { cookie: stranger })).status).toBe(404);
    expect((await api(`/api/v1/progress/${open}`)).status).toBe(200);
    expect((await api(`/api/v1/progress/${randomAddress()}`)).status).toBe(200); // no profile: public
  });

  it("a claim after the period ended is refused; repeating an earlier claim is still fine", async () => {
    const wallet = randomAddress();
    const yesterday = Math.floor(today() / 86_400) * 86_400 - 86_400;
    for (let i = 0; i < 6; i++)
      await seedRound(yesterday + 3600 + i * 60, [{ owner: wallet, score: 5 }]);
    await runUntilIdle(today());
    const key = dailyKey(yesterday);
    const row = await env.DB.prepare(
      "SELECT data FROM progression_periods WHERE wallet = ? AND period_key = ?",
    )
      .bind(wallet, key)
      .first<{ data: string }>();
    const doneIds = Object.keys((JSON.parse(row?.data ?? "{}") as { done: object }).done);
    expect(doneIds.length).toBeGreaterThan(0);
    const cookie = await sessionFor(wallet);
    const id = questInstanceId(wallet, key, doneIds[0] as string);
    const late = await api(`/api/v1/quests/${id}/claim`, { cookie, method: "POST" });
    expect(late.status).toBe(409);
    expect((await errorOf(late)).message).toMatch(/ended/);
    // Had it been claimed in time, a repeat after the period still answers alreadyClaimed.
    await env.DB.prepare(
      `INSERT INTO xp_ledger (id, wallet, source, source_id, amount, reason, rules_version, created_at)
       VALUES (?, ?, 'quest', ?, 50, 'challenge', 1, ?)`,
    )
      .bind(
        `${wallet}:quest:${key}.${doneIds[0]}`,
        wallet,
        `${key}.${doneIds[0]}`,
        yesterday + 7200,
      )
      .run();
    const again = await api(`/api/v1/quests/${id}/claim`, { cookie, method: "POST" });
    expect(await again.json()).toMatchObject({ claimed: true, alreadyClaimed: true });
  });

  it("/quests works signed out, with no progress and no ids", async () => {
    const body = (await (await api("/api/v1/quests")).json()) as {
      signedIn: boolean;
      daily: { periodKey: string; quests: { id: null }[] };
      weekly: { periodKey: string };
      comingSoon: { id: string }[];
    };
    expect(body.signedIn).toBe(false);
    expect(body.daily.periodKey).toBe(dailyKey(today()));
    expect(body.weekly.periodKey).toBe(weeklyKey(today()));
    expect(body.daily.quests).toHaveLength(3);
    expect(body.comingSoon.map((q) => q.id)).toEqual(["special-1", "community-1", "tournament-1"]);
  });

  it("/quests?wallet= shows anyone's progress read-only", async () => {
    await playToday(A);
    const body = (await (await api(`/api/v1/quests?wallet=${A}`)).json()) as {
      signedIn: boolean;
      canClaim: boolean;
      daily: { quests: { state: string }[] };
    };
    expect(body).toMatchObject({ signedIn: false, canClaim: false });
    expect(body.daily.quests.some((q) => q.state === "done")).toBe(true);
    expect((await api("/api/v1/quests?wallet=nope")).status).toBe(400);
  });

  it("/achievements lists the catalog with seasonal instances and a wallet's badges", async () => {
    await playToday(A);
    const body = (await (await api(`/api/v1/achievements?wallet=${A}`)).json()) as {
      catalog: { id: string }[];
      earned: { id: string; evidence: string[] }[];
    };
    expect(body.catalog.map((a) => a.id)).toContain("season-regular@winter-2026");
    const perfect = body.earned.find((e) => e.id === "perfect-1");
    expect(perfect?.evidence.length).toBe(2);
  });

  it("/feed/me shows badges, claims and external events; ingest is idempotent", async () => {
    await playToday(A);
    const ev = {
      id: "tournament:t1:done:A",
      wallet: A,
      type: "tournament.completed",
      occurredAt: today(),
      data: { tournamentId: "t1" },
    };
    expect(await ingestExternalEvent(env.DB, ev)).toEqual({ stored: true });
    expect(await ingestExternalEvent(env.DB, ev)).toEqual({ stored: false });
    await expect(ingestExternalEvent(env.DB, { ...ev, id: "x", type: "made.up" })).rejects.toThrow(
      /Unknown event type/,
    );
    const body = (await (await api("/api/v1/feed/me", { cookie: await sessionFor(A) })).json()) as {
      items: { kind: string }[];
      comingSoon: string[];
    };
    expect(body.items.some((i) => i.kind === "achievement")).toBe(true);
    expect(body.items.some((i) => i.kind === "tournament.completed")).toBe(true);
    expect(body.comingSoon.length).toBeGreaterThan(0);
  });

  it("/streaks/me explains the rules in plain words", async () => {
    const body = (await (
      await api("/api/v1/streaks/me", { cookie: await sessionFor(A) })
    ).json()) as {
      win: { current: number };
      rules: { win: string; day: string };
    };
    expect(body.win.current).toBe(0);
    expect(body.rules.day).toMatch(/freeze/);
  });

  it("the admin rebuild needs the token", async () => {
    expect((await api("/api/v1/internal/progression/rebuild", { method: "POST" })).status).toBe(
      401,
    );
    const res = await api("/api/v1/internal/progression/rebuild", {
      method: "POST",
      headers: { authorization: "Bearer test-admin-secret" },
    });
    expect(res.status).toBe(200);
  });
});
