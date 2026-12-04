// Leaderboards: ranking math, period boundaries, rebuilds, wash-tail flags, the API.
import { env } from "cloudflare:test";
import { wilsonLowerBound } from "@safecrack/shared/stats";
import { beforeEach, describe, expect, it } from "vitest";
import { isLinkedTail, recordFaucetClaim } from "../src/leaderboards/flags";
import { leaderboardsJob, readFeed, rebuildDue } from "../src/leaderboards/job";
import { jobs } from "../src/jobs";
import { createExecutionContext } from "cloudflare:test";
import { parsePeriod, periodAt } from "../src/leaderboards/periods";
import {
  compareRows,
  MIN_CALLS,
  metricScore,
  rankAll,
  rankForScore,
  type WalletAgg,
} from "../src/leaderboards/ranking";
import { GLOBAL, rebuildBoard, rebuildScope } from "../src/leaderboards/rebuild";
import { randomAddress } from "./helpers";
import {
  boardRows,
  createProfiles,
  lb,
  play,
  resetBoards,
  sessionFor,
  settledVault,
} from "./leaderboards-helpers";

// Wednesday 2 Dec 2026, 01:00 UTC.
const T0 = Date.UTC(2026, 11, 2, 1) / 1000;
const DAY = periodAt("day", T0);
const NOW = T0 + 20 * 3600;

const agg = (wallet: string, calls: number, correct: number, more: Partial<WalletAgg> = {}) =>
  ({
    wallet,
    tickets: calls / 5,
    calls,
    correct,
    perfect: 0,
    streak: 0,
    lastSlot: 0,
    prevCalls: 0,
    prevCorrect: 0,
    isNew: false,
    tailed: 0,
    ...more,
  }) satisfies WalletAgg;

describe("ranking math", () => {
  it("Wilson puts 5 of 5 below 80 of 100, and 5 of 5 doesn't even qualify", () => {
    expect(wilsonLowerBound(5, 5)).toBeLessThan(wilsonLowerBound(80, 100));
    const rows = rankAll("accuracy", [agg("lucky", 5, 5), agg("steady", 100, 80)]);
    expect(rows.map((r) => r.wallet)).toEqual(["steady"]);
  });

  it("needs the minimum calls on every board", () => {
    const short = agg("short", MIN_CALLS - 5, MIN_CALLS - 5, { perfect: 3, streak: 3 });
    for (const m of ["accuracy", "perfect", "correct", "volume", "streak"] as const) {
      expect(metricScore(m, short)).toBeNull();
      expect(metricScore(m, { ...short, calls: MIN_CALLS, tickets: 4 })).not.toBeNull();
    }
  });

  it("breaks ties by volume, then the earlier last ticket, then wallet", () => {
    const rows = rankAll("correct", [
      agg("d", 20, 15, { lastSlot: 5 }),
      agg("c", 25, 15, { lastSlot: 9 }),
      agg("b", 20, 15, { lastSlot: 3 }),
      agg("a", 20, 15, { lastSlot: 3 }),
    ]);
    expect(rows.map((r) => [r.wallet, r.rank])).toEqual([
      ["c", 1],
      ["a", 2],
      ["b", 3],
      ["d", 4],
    ]);
    expect(
      compareRows({ ...rows[0], lastSlot: 0 } as never, { ...rows[0], lastSlot: 0 } as never),
    ).toBe(0);
  });

  it("improved counts only new players who got better", () => {
    const better = agg("new", 40, 34, { isNew: true, prevCalls: 40, prevCorrect: 20 });
    expect(metricScore("improved", better)).toBeGreaterThan(0);
    expect(metricScore("improved", { ...better, isNew: false })).toBeNull();
    expect(metricScore("improved", { ...better, prevCorrect: 38 })).toBeNull();
  });

  it("rankForScore places a score among sorted scores, ties after", () => {
    expect(rankForScore([9, 7, 7, 3], 7)).toBe(4);
    expect(rankForScore([9, 7, 7, 3], 10)).toBe(1);
    expect(rankForScore([], 1)).toBe(1);
  });
});

describe("periods (UTC)", () => {
  it("puts 23:59:59 in that day and 00:00 in the next", () => {
    const end = Date.UTC(2026, 11, 2, 23, 59, 59) / 1000;
    expect(periodAt("day", end).key).toBe("day:2026-12-02");
    expect(periodAt("day", end + 1).key).toBe("day:2026-12-03");
  });

  it("weeks start on Monday, months on the 1st", () => {
    expect(periodAt("week", T0).key).toBe("week:2026-11-30");
    expect(periodAt("week", Date.UTC(2026, 10, 29, 23, 59) / 1000).key).toBe("week:2026-11-23");
    expect(periodAt("month", T0)).toMatchObject({
      key: "month:2026-12",
      start: Date.UTC(2026, 11, 1) / 1000,
      end: Date.UTC(2027, 0, 1) / 1000,
    });
  });

  it("parses keys and aliases and refuses bad ones", () => {
    expect(parsePeriod("weekly", T0)?.key).toBe("week:2026-11-30");
    expect(parsePeriod("day:2026-12-02", T0)?.start).toBe(DAY.start);
    expect(parsePeriod("week:2026-12-01", T0)).toBeNull(); // not a Monday
    expect(parsePeriod("month:2026-13", T0)).toBeNull();
    expect(parsePeriod("yearly", T0)).toBeNull();
  });
});

describe("board rebuilds", () => {
  beforeEach(resetBoards);

  it("ranks by Wilson with the cutoff, and a settle at midnight lands in the next day", async () => {
    const [a, b, c] = [randomAddress(), randomAddress(), randomAddress()];
    await play(a, 4, 5, T0); // 20/20
    await play(b, 10, 4, T0); // 40/50
    await play(c, 2, 5, T0); // 10/10: below the cutoff
    await settledVault(DAY.end, [{ owner: b, right: 0 }]); // next day: doesn't count today
    await rebuildBoard(env.DB, GLOBAL, DAY, { now: NOW });
    const rows = (await boardRows(GLOBAL, DAY.key)).filter((r) => r.metric === "accuracy");
    expect(rows.map((r) => [r.wallet, r.rank, r.calls, r.correct])).toEqual([
      [a, 1, 20, 20],
      [b, 2, 50, 40],
    ]);
    const meta = await env.DB.prepare("SELECT * FROM board_meta WHERE period_key = ?")
      .bind(DAY.key)
      .first();
    expect(meta).toMatchObject({ players: 3, eligible: 2, tickets: 16, dirty: 0 });
  });

  it("counts streaks and perfect tickets inside the period", async () => {
    const a = randomAddress();
    // hit hit miss hit hit hit (3+ right is a hit), 5/5 twice.
    for (const [i, right] of [5, 3, 1, 4, 3, 5].entries()) await play(a, 1, right, T0 + i * 900);
    await rebuildBoard(env.DB, GLOBAL, DAY, { now: NOW });
    const rows = await boardRows(GLOBAL, DAY.key);
    expect(rows.find((r) => r.metric === "streak")).toMatchObject({ score: 3, streak: 3 });
    expect(rows.find((r) => r.metric === "perfect")).toMatchObject({ score: 2 });
  });

  it("two runs give identical rows and the second writes nothing", async () => {
    for (let i = 0; i < 6; i++) await play(randomAddress(), 4 + i, i % 6, T0 + i * 60);
    const first = await rebuildBoard(env.DB, GLOBAL, DAY, { now: NOW });
    const rows1 = await boardRows(GLOBAL, DAY.key);
    const second = await rebuildBoard(env.DB, GLOBAL, DAY, { now: NOW + 60 });
    expect(await boardRows(GLOBAL, DAY.key)).toEqual(rows1);
    expect(first.written).toBeGreaterThan(0);
    expect(second).toMatchObject({ written: 0, deleted: 0 });
  });

  it("a board rebuilt from scratch equals the one the job updated vault by vault", async () => {
    const wallets = Array.from({ length: 5 }, randomAddress);
    let t = T0;
    // The job runs after every settled vault, like the cron does.
    for (let round = 0; round < 8; round++) {
      await settledVault(
        t,
        wallets.map((w, i) => ({ owner: w, right: (round + i) % 6 })),
      );
      await readFeed(env.DB, t + 30);
      await rebuildDue(env.DB, t + 30, 10);
      t += 900;
    }
    const incremental = await boardRows(GLOBAL, DAY.key);
    expect(incremental.length).toBeGreaterThan(0);
    await env.DB.prepare("DELETE FROM board_entries").run();
    await rebuildBoard(env.DB, GLOBAL, DAY, { now: t });
    expect(await boardRows(GLOBAL, DAY.key)).toEqual(incremental);
  });

  it("a recompute failing midway keeps the previous board", async () => {
    const a = randomAddress();
    await play(a, 4, 4, T0);
    await rebuildBoard(env.DB, GLOBAL, DAY, { now: NOW });
    const before = await boardRows(GLOBAL, DAY.key);
    await play(randomAddress(), 4, 5, T0 + 3600);
    // A database whose write batch fails on its last statement (after the row upserts).
    const failing = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "batch") {
          return async (stmts: D1PreparedStatement[]) => {
            if (stmts.length <= 3) return target.batch(stmts); // the reads
            return target.batch([...stmts, target.prepare("INSERT INTO no_such_table VALUES (1)")]);
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    await expect(rebuildBoard(failing, GLOBAL, DAY, { now: NOW + 60 })).rejects.toThrow();
    expect(await boardRows(GLOBAL, DAY.key)).toEqual(before);
  });

  it("an opted-out wallet is absent from the board", async () => {
    const [shy, open] = [randomAddress(), randomAddress()];
    await play(shy, 4, 5, T0);
    await play(open, 4, 4, T0);
    await createProfiles();
    await env.DB.prepare(
      "INSERT INTO profiles (wallet, handle, hide_from_boards) VALUES (?, 'shy', 1)",
    )
      .bind(shy)
      .run();
    await rebuildBoard(env.DB, GLOBAL, DAY, { now: NOW });
    const wallets = new Set((await boardRows(GLOBAL, DAY.key)).map((r) => r.wallet));
    expect(wallets.has(shy)).toBe(false);
    expect(wallets.has(open)).toBe(true);
  });

  it("a scope board only ranks its members", async () => {
    const [m1, m2, out] = [randomAddress(), randomAddress(), randomAddress()];
    for (const w of [m1, m2, out]) await play(w, 4, 4, T0);
    await rebuildBoard(env.DB, "community:abc", DAY, { members: [m1, m2], now: NOW });
    const wallets = new Set((await boardRows("community:abc", DAY.key)).map((r) => r.wallet));
    expect([...wallets].sort()).toEqual([m1, m2].sort());
    const all = await rebuildScope(env.DB, "team:t1", [m1], NOW);
    expect(all.map((r) => r.periodKey)).toEqual([
      "day:2026-12-02",
      "week:2026-11-30",
      "month:2026-12",
      "all",
    ]);
    await expect(rebuildScope(env.DB, GLOBAL, [m1], NOW)).rejects.toThrow();
  });
});

describe("wash-tail flags", () => {
  beforeEach(resetBoards);

  it("excludes and logs a single-poster tailer while a normal tailer stays", async () => {
    const [poster, wash, fan] = [randomAddress(), randomAddress(), randomAddress()];
    // The poster plays 5 vaults; `wash` tails only the poster, `fan` tails too but also plays.
    for (let i = 0; i < 5; i++) {
      const picks = 0b11110;
      await settledVault(T0 + i * 900, [
        { owner: poster, right: 4, picks },
        { owner: wash, right: 4, picks, poster },
        { owner: fan, right: 4, picks, poster },
        { owner: fan, right: 3 },
      ]);
    }
    const feed = await readFeed(env.DB, NOW);
    expect(feed.flagged).toBe(1);
    const flags = await env.DB.prepare(
      "SELECT wallet, related, reason, status FROM board_flags",
    ).all();
    expect(flags.results).toEqual([
      { wallet: wash, related: poster, reason: "single_poster", status: "open" },
    ]);
    await rebuildDue(env.DB, NOW, 10);
    const rows = await boardRows(GLOBAL, DAY.key);
    const ranked = new Set(rows.map((r) => r.wallet));
    expect(ranked.has(wash)).toBe(false);
    expect(ranked.has(fan)).toBe(true);
    expect(await isLinkedTail(env.DB, wash, poster)).toBe(true);
    expect(await isLinkedTail(env.DB, fan, poster)).toBe(false);
    // The poster counts one tailer: the fan (the wash wallet is linked).
    expect(rows.find((r) => r.metric === "tailed")).toMatchObject({ wallet: poster, score: 1 });
  });

  it("links a tailer that claimed the faucet from the poster's network the same day", async () => {
    const [poster, alt] = [randomAddress(), randomAddress()];
    await recordFaucetClaim(env, poster, "102.89.4.17", T0);
    await recordFaucetClaim(env, alt, "102.89.4.200", T0);
    const buckets = await env.DB.prepare("SELECT bucket FROM faucet_buckets").all<{
      bucket: string;
    }>();
    expect(buckets.results).toHaveLength(2);
    expect(buckets.results[0]?.bucket).toBe(buckets.results[1]?.bucket);
    expect(JSON.stringify(buckets.results)).not.toContain("102.89");
    await settledVault(T0, [
      { owner: poster, right: 5, picks: 0b11111 },
      { owner: alt, right: 5, picks: 0b11111, poster },
    ]);
    await readFeed(env.DB, NOW);
    const flag = await env.DB.prepare("SELECT reason FROM board_flags WHERE wallet = ?")
      .bind(alt)
      .first();
    expect(flag).toEqual({ reason: "faucet_network" });
  });

  it("a different network or a burner link decides it", async () => {
    const [poster, stranger, burner] = [randomAddress(), randomAddress(), randomAddress()];
    await recordFaucetClaim(env, poster, "102.89.4.17", T0);
    await recordFaucetClaim(env, stranger, "41.58.1.1", T0);
    await env.DB.prepare(
      "INSERT INTO wallet_links (a, b, source, evidence, created_at) VALUES (?, ?, 'burner', '{}', 0)",
    )
      .bind(...[poster, burner].sort())
      .run();
    await settledVault(T0, [
      { owner: poster, right: 5, picks: 0b11111 },
      { owner: stranger, right: 5, picks: 0b11111, poster },
      { owner: stranger, right: 2 },
      { owner: burner, right: 5, picks: 0b11111, poster },
      { owner: burner, right: 2 },
    ]);
    await readFeed(env.DB, NOW);
    const flags = await env.DB.prepare("SELECT wallet, reason FROM board_flags").all();
    expect(flags.results).toEqual([{ wallet: burner, reason: "burner_link" }]);
  });
});

describe("the job's change feed", () => {
  beforeEach(resetBoards);

  it("is registered, and does nothing while the flag is off", async () => {
    expect(jobs).toContain(leaderboardsJob);
    await play(randomAddress(), 4, 5, T0);
    await leaderboardsJob.run(
      { ...env, FEATURE_LEADERBOARDS: "off" },
      createExecutionContext(),
      NOW * 1000,
    );
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM board_meta").first()).toEqual({ n: 0 });
    await leaderboardsJob.run(
      { ...env, FEATURE_LEADERBOARDS: "on" },
      createExecutionContext(),
      NOW * 1000,
    );
    expect(await boardRows(GLOBAL, DAY.key)).not.toEqual([]);
  });

  it("marks only the boards a settle touches, and restarts when the read model is reset", async () => {
    await play(randomAddress(), 1, 5, T0);
    await readFeed(env.DB, NOW);
    const keys = (
      await env.DB.prepare("SELECT period_key FROM board_meta WHERE dirty = 1").all()
    ).results
      .map((r) => r.period_key)
      .sort();
    expect(keys).toEqual(["all", "day:2026-12-02", "month:2026-12", "week:2026-11-30"]);
    const again = await readFeed(env.DB, NOW);
    expect(again).toMatchObject({ marked: 0, done: true });
    await env.DB.prepare("DELETE FROM indexed_txs").run();
    await play(randomAddress(), 1, 5, T0);
    const reset = await readFeed(env.DB, NOW);
    expect(reset.done).toBe(false);
    expect(await env.DB.prepare("SELECT * FROM board_cursor").first()).toBeNull();
  });

  it("rebuilds at most `max` boards per tick and holds the all-time board for 15 minutes", async () => {
    await play(randomAddress(), 4, 5, T0);
    await readFeed(env.DB, NOW);
    expect(await rebuildDue(env.DB, NOW, 2)).toHaveLength(2);
    expect(await rebuildDue(env.DB, NOW, 10)).toHaveLength(2);
    expect(await rebuildDue(env.DB, NOW, 10)).toEqual([]);
    await play(randomAddress(), 1, 5, T0 + 7200);
    await readFeed(env.DB, NOW + 60);
    // Everything is dirty again, but all-time was computed a minute ago.
    expect((await rebuildDue(env.DB, NOW + 60, 10)).sort()).toEqual([
      "day:2026-12-02",
      "month:2026-12",
      "week:2026-11-30",
    ]);
    expect(await rebuildDue(env.DB, NOW + 960, 10)).toEqual(["all"]);
  });
});

describe("leaderboard API", () => {
  beforeEach(resetBoards);

  it("is a 404 with the flag off", async () => {
    const res = await lb(`/api/v1/leaderboards/global/${DAY.key}`, { env: {} });
    expect(res.status).toBe(404);
  });

  it("answers an empty board", async () => {
    const res = await lb(`/api/v1/leaderboards/global/${DAY.key}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      items: [],
      computedAt: null,
      stale: false,
      nextCursor: null,
      minCalls: MIN_CALLS,
    });
  });

  it("refuses unknown scopes, periods and metrics", async () => {
    for (const path of [
      "planet/daily",
      "global/yearly",
      "global/daily?metric=luck",
      "global/all?metric=improved",
    ]) {
      expect((await lb(`/api/v1/leaderboards/${path}`)).status).toBe(400);
    }
  });

  it("pages rows, sends an ETag and answers 304 on a match", async () => {
    for (let i = 0; i < 5; i++) await play(randomAddress(), 4, 5 - (i % 3), T0 + i * 60);
    await rebuildBoard(env.DB, GLOBAL, DAY, { now: NOW });
    const res = await lb(`/api/v1/leaderboards/global/${DAY.key}?limit=2`);
    const body = (await res.json()) as { items: { rank: number }[]; nextCursor: string };
    expect(body.items.map((r) => r.rank)).toEqual([1, 2]);
    const next = (await (
      await lb(`/api/v1/leaderboards/global/${DAY.key}?limit=2&cursor=${body.nextCursor}`)
    ).json()) as { items: { rank: number }[] };
    expect(next.items.map((r) => r.rank)).toEqual([3, 4]);
    const etag = res.headers.get("etag") as string;
    expect(etag).toMatch(/^W\/"lb-/);
    const again = await lb(`/api/v1/leaderboards/global/${DAY.key}?limit=2`, {
      headers: { "if-none-match": etag },
    });
    expect(again.status).toBe(304);
  });

  it("flags a stale snapshot", async () => {
    await play(randomAddress(), 4, 5, T0);
    await rebuildBoard(env.DB, GLOBAL, DAY, { now: NOW });
    const old = Math.floor(Date.now() / 1000) - 3600;
    await env.DB.prepare(
      "UPDATE board_meta SET dirty = 1, dirty_since = ?, marked_at = ? WHERE period_key = ?",
    )
      .bind(old, old, DAY.key)
      .run();
    const body = (await (await lb(`/api/v1/leaderboards/global/${DAY.key}`)).json()) as {
      stale: boolean;
      items: unknown[];
    };
    expect(body.stale).toBe(true);
    expect(body.items).toHaveLength(1);
  });

  it("shows handles from public profiles", async () => {
    const a = randomAddress();
    await play(a, 4, 5, T0);
    await createProfiles();
    await env.DB.prepare(
      "INSERT INTO profiles (wallet, handle, display_name) VALUES (?, 'ace', 'Ace')",
    )
      .bind(a)
      .run();
    await rebuildBoard(env.DB, GLOBAL, DAY, { now: NOW });
    const body = (await (await lb(`/api/v1/leaderboards/global/${DAY.key}`)).json()) as {
      items: { handle: string; displayName: string; accuracy: number }[];
    };
    expect(body.items[0]).toMatchObject({ handle: "ace", displayName: "Ace", accuracy: 1 });
  });
});

describe("my rank", () => {
  beforeEach(resetBoards);

  it("needs a session", async () => {
    expect((await lb(`/api/v1/leaderboards/global/${DAY.key}/me`)).status).toBe(401);
  });

  it("is exact in the top 200 and tells a newcomer how many calls are left", async () => {
    const [a, b] = [randomAddress(), randomAddress()];
    await play(a, 4, 5, T0);
    await play(b, 2, 5, T0);
    await rebuildBoard(env.DB, GLOBAL, DAY, { now: NOW });
    const mine = await (
      await lb(`/api/v1/leaderboards/global/${DAY.key}/me`, { cookie: await sessionFor(a) })
    ).json();
    expect(mine).toMatchObject({ rank: 1, inTop: true, approx: false });
    const theirs = await (
      await lb(`/api/v1/leaderboards/global/${DAY.key}/me`, { cookie: await sessionFor(b) })
    ).json();
    expect(theirs).toMatchObject({ rank: null, calls: 10, callsNeeded: 10, approx: false });
  });

  it("beyond 200: approx without player_stats_daily, counted with it", async () => {
    const day = DAY.key.slice(4);
    const others = Array.from({ length: 205 }, randomAddress);
    const me = randomAddress();
    // 205 wallets better than me, as daily rows (what profiles-stats keeps) and on the board.
    await env.DB.batch(
      others.map((w, i) =>
        env.DB.prepare(
          `INSERT INTO board_entries (scope, period_key, metric, wallet, score, rank, calls, correct,
             tickets, perfect, streak, updated_at) VALUES ('global', ?, 'accuracy', ?, 0.9, ?, 20, 20, 4, 0, 0, 0)`,
        ).bind(DAY.key, w, i + 1),
      ),
    );
    await env.DB.prepare(
      "INSERT INTO board_meta (scope, period_key, computed_at, row_count, eligible) VALUES ('global', ?, ?, 200, 206)",
    )
      .bind(DAY.key, NOW)
      .run();
    await play(me, 4, 3, T0); // 12/20
    const cookie = await sessionFor(me);
    const approx = await (await lb(`/api/v1/leaderboards/global/${DAY.key}/me`, { cookie })).json();
    expect(approx).toMatchObject({ rank: null, approx: true, beyond: 200, outOf: 206 });

    await env.DB.prepare(
      `CREATE TABLE player_stats_daily (wallet TEXT NOT NULL, day TEXT NOT NULL, tickets INTEGER NOT NULL,
         calls INTEGER NOT NULL, correct INTEGER NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (wallet, day))`,
    ).run();
    await env.DB.batch([
      ...others.map((w, i) =>
        env.DB.prepare("INSERT INTO player_stats_daily VALUES (?, ?, 4, 20, ?, 0)").bind(
          w,
          day,
          i < 3 ? 10 : 18,
        ),
      ),
      env.DB.prepare("INSERT INTO player_stats_daily VALUES (?, ?, 4, 20, 12, 0)").bind(me, day),
    ]);
    const { resetTableCache } = await import("../src/leaderboards/rebuild");
    resetTableCache();
    const counted = await (
      await lb(`/api/v1/leaderboards/global/${DAY.key}/me`, { cookie })
    ).json();
    // 202 wallets with 18/20 beat 12/20; the 3 with 10/20 don't.
    expect(counted).toMatchObject({ rank: 203, approx: false, inTop: false });
  });
});

describe("flag review", () => {
  beforeEach(resetBoards);

  it("is for admins only, and clearing a flag marks the open boards dirty", async () => {
    const admin = randomAddress();
    const [w, p] = [randomAddress(), randomAddress()];
    await env.DB.prepare(
      "INSERT INTO board_flags (wallet, related, reason, evidence, created_at) VALUES (?, ?, 'single_poster', '{\"tickets\":5}', 1)",
    )
      .bind(w, p)
      .run();
    const someone = await sessionFor(randomAddress());
    expect((await lb("/api/v1/admin/leaderboards/flags", { cookie: someone })).status).toBe(403);
    const cookie = await sessionFor(admin);
    const as = { cookie, env: { FEATURE_LEADERBOARDS: "on", ADMIN_WALLETS: `x, ${admin}` } };
    const list = (await (await lb("/api/v1/admin/leaderboards/flags", as)).json()) as {
      items: { id: number; evidence: unknown }[];
    };
    expect(list.items).toHaveLength(1);
    expect(list.items[0]?.evidence).toEqual({ tickets: 5 });
    const id = list.items[0]?.id;
    const res = await lb(`/api/v1/admin/leaderboards/flags/${id}`, {
      ...as,
      body: { status: "cleared" },
    });
    expect(res.status).toBe(200);
    const row = await env.DB.prepare("SELECT status, reviewed_by FROM board_flags").first();
    expect(row).toEqual({ status: "cleared", reviewed_by: admin });
    const dirty = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM board_meta WHERE dirty = 1",
    ).first();
    expect(dirty).toEqual({ n: 4 });
  });
});
