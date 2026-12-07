// Leaderboards: ranking math, period boundaries, rebuilds, wash-tail flags, the API.
import { env } from "cloudflare:test";
import { wilsonLowerBound } from "@safecrack/shared/stats";
import { beforeEach, describe, expect, it } from "vitest";
import { createExecutionContext } from "cloudflare:test";
import { forgetCard } from "../src/profiles/cards";
import { clearBoardCache } from "../src/routes/leaderboards";
import { jobs } from "../src/jobs";
import {
  FAUCET_KEEP_DAYS,
  isLinkedTail,
  pruneFaucetStatement,
  recordFaucetClaim,
} from "../src/leaderboards/flags";
import { leaderboardsJob, readFeed, rebuildDue } from "../src/leaderboards/job";
import { EARLIEST, parsePeriod, periodAt } from "../src/leaderboards/periods";
import {
  compareRows,
  MIN_CALLS,
  metricScore,
  rankAll,
  rankForScore,
  type WalletAgg,
} from "../src/leaderboards/ranking";
import { GLOBAL, rebuildBoard, rebuildScope, refreshDay } from "../src/leaderboards/rebuild";
import { randomAddress } from "./helpers";
import {
  boardRows,
  build,
  lb,
  play,
  profile,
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

  it("ranks 500 wallets on every board well inside the CPU budget", () => {
    const wallets = Array.from({ length: 500 }, (_, i) =>
      agg(`w${String(i).padStart(4, "0")}`, 20 + (i % 40) * 5, 10 + (i % 17), {
        perfect: i % 5,
        streak: i % 7,
        lastSlot: i,
        tailed: i % 3,
        isNew: i % 2 === 0,
        prevCalls: 40,
        prevCorrect: 15,
      }),
    );
    const metrics = [
      "accuracy",
      "perfect",
      "correct",
      "volume",
      "streak",
      "improved",
      "tailed",
    ] as const;
    const run = () => {
      for (const m of metrics) rankAll(m, wallets).slice(0, 200);
    };
    // The ranking is the only JS work in a rebuild (D1 does the adding up). workerd's clock only
    // moves when I/O happens, so time alone could pass vacuously: count the comparisons too (the
    // work the CPU does) and time a loop of rebuilds with Date.now.
    let compares = 0;
    const realSort = Array.prototype.sort;
    Array.prototype.sort = function (this: unknown[], cmp?: (a: never, b: never) => number) {
      const counted = cmp
        ? (x: never, y: never) => {
            compares++;
            return cmp(x, y);
          }
        : undefined;
      return realSort.call(this, counted as never);
    } as typeof Array.prototype.sort;
    try {
      run();
    } finally {
      Array.prototype.sort = realSort;
    }
    // Measured 19,240 for 7 boards x 500 wallets (about 5.5 per wallet per board, n log n).
    expect(compares).toBeGreaterThan(7 * 500);
    expect(compares).toBeLessThan(30_000);
    // Best of five batches keeps a busy machine from failing the time check; the comparison
    // count above is the exact one.
    run(); // warm up the JIT
    const batches = Array.from({ length: 5 }, () => {
      const t = Date.now();
      for (let i = 0; i < 10; i++) run();
      return (Date.now() - t) / 10;
    });
    const perRebuild = Math.min(...batches);
    expect(perRebuild).toBeLessThan(5);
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
    await build(DAY, NOW);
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
    await build(DAY, NOW);
    const rows = await boardRows(GLOBAL, DAY.key);
    expect(rows.find((r) => r.metric === "streak")).toMatchObject({ score: 3, streak: 3 });
    expect(rows.find((r) => r.metric === "perfect")).toMatchObject({ score: 2 });
  });

  it("carries a streak across days, and a miss in between breaks it", async () => {
    const [a, b] = [randomAddress(), randomAddress()];
    const next = periodAt("day", DAY.end);
    const week = periodAt("week", T0);
    // Four vaults a day (4 tickets = the 20-call minimum), the last four of day one and the
    // first four of day two. H = 3+ right, m = miss.
    const day1 = (i: number) => DAY.end - (4 - i) * 900;
    const day2 = (i: number) => DAY.end + (i + 1) * 900;
    for (const [i, right] of [1, 1, 4, 4].entries()) await play(a, 1, right, day1(i)); // m m H H
    for (const [i, right] of [4, 4, 1, 1].entries()) await play(a, 1, right, day2(i)); // H H m m
    for (const [i, right] of [1, 1, 4, 4].entries()) await play(b, 1, right, day1(i)); // m m H H
    for (const [i, right] of [1, 4, 4, 4].entries()) await play(b, 1, right, day2(i)); // m H H H
    await build(DAY, NOW);
    await build(next, NOW + 86_400);
    await build(week, NOW + 86_400);
    const streak = async (key: string) =>
      Object.fromEntries(
        (await boardRows(GLOBAL, key))
          .filter((r) => r.metric === "streak")
          .map((r) => [r.wallet, r.score]),
      );
    expect(await streak(DAY.key)).toEqual({ [a]: 2, [b]: 2 });
    expect(await streak(next.key)).toEqual({ [a]: 2, [b]: 3 });
    // a: H H (end of day one) + H H (start of day two) = 4. b: the miss opens day two, so 3.
    expect(await streak(week.key)).toEqual({ [a]: 4, [b]: 3 });
  });

  it("counts a vault only with enough tickets from enough different wallets", async () => {
    const [a, b] = [randomAddress(), randomAddress()];
    const alone = (t: number, owner: string) =>
      settledVault(t, [{ owner, right: 4 }], { pad: false });
    for (let i = 0; i < 4; i++) await alone(T0 + i * 900, a); // one ticket in the vault
    for (let i = 0; i < 4; i++) {
      // three tickets, all one wallet's
      await settledVault(
        T0 + 4000 + i * 900,
        [
          { owner: b, right: 4 },
          { owner: b, right: 4 },
          { owner: b, right: 4 },
        ],
        { pad: false },
      );
    }
    await build(DAY, NOW);
    expect(await boardRows(GLOBAL, DAY.key)).toEqual([]);
    // Two wallets and three tickets is a vault.
    for (let i = 0; i < 4; i++) {
      await settledVault(
        T0 + 8000 + i * 900,
        [
          { owner: a, right: 4 },
          { owner: b, right: 4 },
          { owner: a, right: 2 },
        ],
        {
          pad: false,
        },
      );
    }
    await build(DAY, NOW + 60);
    const wallets = new Set((await boardRows(GLOBAL, DAY.key)).map((r) => r.wallet));
    expect(wallets).toEqual(new Set([a, b]));
  });

  it("two runs give identical rows and the second writes nothing", async () => {
    for (let i = 0; i < 6; i++) await play(randomAddress(), 4 + i, i % 6, T0 + i * 60);
    const first = await build(DAY, NOW);
    const rows1 = await boardRows(GLOBAL, DAY.key);
    const second = await build(DAY, NOW + 60);
    expect(await boardRows(GLOBAL, DAY.key)).toEqual(rows1);
    expect(first.written).toBeGreaterThan(0);
    expect(second).toMatchObject({ written: 0, deleted: 0 });
  });

  it("one player moving up rewrites only that player's rows", async () => {
    const wallets = Array.from({ length: 30 }, randomAddress);
    // Everyone has 4 tickets; ranks 1..30 by right calls, no ties.
    for (const [i, w] of wallets.entries()) await play(w, 4, i < 5 ? 5 : 4, T0 + i);
    await build(DAY, NOW);
    // The last wallet plays one more perfect ticket: it climbs to the top of 3 boards.
    await play(wallets[29] as string, 1, 5, T0 + 5000);
    const res = await build(DAY, NOW + 60);
    // Its own rows only (accuracy, correct, volume, perfect...), not the 29 below it.
    expect(res.written).toBeLessThanOrEqual(7);
  });

  it("a board rebuilt from scratch equals the ones the job updated vault by vault", async () => {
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
    await readFeed(env.DB, t + 30);
    await rebuildDue(env.DB, t + 30, 10); // week, month and all-time pick up the last day
    const periods = (["day", "week", "month", "all"] as const).map((k) => periodAt(k, T0));
    const incremental = await Promise.all(periods.map((p) => boardRows(GLOBAL, p.key)));
    expect(incremental[0]?.length).toBeGreaterThan(0);
    expect(incremental.every((rows) => rows.length > 0)).toBe(true);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM board_entries"),
      env.DB.prepare("DELETE FROM board_daily"),
      env.DB.prepare("DELETE FROM board_days"),
      env.DB.prepare("DELETE FROM board_tails"),
    ]);
    for (const p of periods) await build(p, t + 60);
    for (const [i, p] of periods.entries()) {
      expect(await boardRows(GLOBAL, p.key), p.key).toEqual(incremental[i]);
    }
  });

  it("a recompute failing midway keeps the previous board", async () => {
    const a = randomAddress();
    await play(a, 4, 4, T0);
    await build(DAY, NOW);
    const before = await boardRows(GLOBAL, DAY.key);
    await play(randomAddress(), 4, 5, T0 + 3600);
    await refreshDay(env.DB, DAY.start, NOW + 30);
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
    await profile(shy, { handle: "shy", hide: true });
    await build(DAY, NOW);
    const wallets = new Set((await boardRows(GLOBAL, DAY.key)).map((r) => r.wallet));
    expect(wallets.has(shy)).toBe(false);
    expect(wallets.has(open)).toBe(true);
  });

  it("a scope board only ranks its members", async () => {
    const [m1, m2, out] = [randomAddress(), randomAddress(), randomAddress()];
    for (const w of [m1, m2, out]) await play(w, 4, 4, T0);
    await build(DAY, NOW, "community:abc", [m1, m2]);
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
  const on = { ...env, FEATURE_LEADERBOARDS: "on" };

  /** `n` vaults: the poster plays, the tailer tails it, and plays `own` own tickets per vault. */
  async function tailing(poster: string, tailer: string, n: number, own: number) {
    for (let i = 0; i < n; i++) {
      const picks = 0b11110;
      await settledVault(T0 + i * 900, [
        { owner: poster, right: 4, picks },
        { owner: tailer, right: 4, picks, poster },
        ...Array.from({ length: own }, () => ({ owner: tailer, right: 3 })),
      ]);
    }
  }
  const flagsOf = async () =>
    (await env.DB.prepare("SELECT wallet, related, reason, status FROM board_flags").all()).results;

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
        { owner: fan, right: 3 },
      ]);
    }
    const feed = await readFeed(env.DB, NOW);
    expect(feed.flagged).toBe(1);
    expect(await flagsOf()).toEqual([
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

  it("one original ticket doesn't evade it, a real mix of play does", async () => {
    const [poster, sly, real] = [randomAddress(), randomAddress(), randomAddress()];
    await tailing(poster, sly, 5, 0);
    await settledVault(T0 + 9000, [{ owner: sly, right: 3 }]); // 5 tails + 1 own = 83%
    await tailing(poster, real, 5, 1); // 5 tails + 5 own = 50%
    await readFeed(env.DB, NOW);
    expect((await flagsOf()).map((f) => f.wallet)).toEqual([sly]);
  });

  it("links a tailer that claimed the faucet from the poster's network within a week", async () => {
    const [poster, alt, late] = [randomAddress(), randomAddress(), randomAddress()];
    const day = 86_400;
    await recordFaucetClaim(on, poster, "102.89.4.17", T0);
    await recordFaucetClaim(on, alt, "102.89.4.200", T0 + 3 * day);
    await recordFaucetClaim(on, late, "102.89.4.31", T0 + 20 * day);
    const buckets = await env.DB.prepare("SELECT bucket FROM faucet_buckets").all<{
      bucket: string;
    }>();
    expect(buckets.results).toHaveLength(3);
    expect(new Set(buckets.results.map((b) => b.bucket)).size).toBe(1);
    expect(JSON.stringify(buckets.results)).not.toContain("102.89");
    for (const tailer of [alt, late]) {
      await settledVault(T0, [
        { owner: poster, right: 5, picks: 0b11111 },
        { owner: tailer, right: 5, picks: 0b11111, poster },
      ]);
    }
    await readFeed(env.DB, NOW);
    expect(await flagsOf()).toEqual([
      { wallet: alt, related: poster, reason: "faucet_network", status: "open" },
    ]);
  });

  it("a different network is no link, and nothing is recorded with the flag off", async () => {
    const [poster, stranger, off] = [randomAddress(), randomAddress(), randomAddress()];
    await recordFaucetClaim(on, poster, "102.89.4.17", T0);
    await recordFaucetClaim(on, stranger, "41.58.1.1", T0);
    await recordFaucetClaim({ ...env, FEATURE_LEADERBOARDS: "off" }, off, "102.89.4.18", T0);
    expect(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM faucet_buckets").first<{ n: number }>())?.n,
    ).toBe(2);
    await settledVault(T0, [
      { owner: poster, right: 5, picks: 0b11111 },
      { owner: stranger, right: 5, picks: 0b11111, poster },
      { owner: stranger, right: 2 },
    ]);
    await readFeed(env.DB, NOW);
    expect(await flagsOf()).toEqual([]);
  });

  it("prunes network buckets nobody can match any more", async () => {
    const [a, b] = [randomAddress(), randomAddress()];
    await recordFaucetClaim(on, a, "102.89.4.17", T0 - (FAUCET_KEEP_DAYS + 2) * 86_400);
    await recordFaucetClaim(on, b, "41.58.1.1", T0);
    await pruneFaucetStatement(env.DB, T0).run();
    const left = await env.DB.prepare("SELECT wallet FROM faucet_buckets").all();
    expect(left.results).toEqual([{ wallet: b }]);
  });

  it("counts a tailer toward 'tailed' only with the minimum calls", async () => {
    const poster = randomAddress();
    const fresh = Array.from({ length: 3 }, randomAddress);
    const regular = randomAddress();
    for (let i = 0; i < 4; i++) {
      const picks = 0b11110;
      await settledVault(T0 + i * 900, [
        { owner: poster, right: 4, picks },
        ...fresh.map((w) => ({ owner: w, right: 4, picks, poster })),
        { owner: regular, right: 4, picks, poster },
        { owner: regular, right: 3 },
      ]);
    }
    // `fresh` wallets stop at 4 tickets = 20 calls, so cut them to 3 tickets by dropping one vault.
    await env.DB.prepare(
      `DELETE FROM tickets WHERE owner IN (SELECT value FROM json_each(?))
         AND round = (SELECT address FROM rounds ORDER BY closed_at DESC LIMIT 1)`,
    )
      .bind(JSON.stringify(fresh))
      .run();
    await build(DAY, NOW);
    const tailed = (await boardRows(GLOBAL, DAY.key)).find((r) => r.metric === "tailed");
    // Only the regular (4 tails + 4 own = 8 tickets) counts; three wallets with 15 calls don't.
    expect(tailed).toMatchObject({ wallet: poster, score: 1 });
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

  it("marks the settled day, and restarts when the read model is reset", async () => {
    await play(randomAddress(), 1, 5, T0);
    await readFeed(env.DB, NOW);
    const keys = (
      await env.DB.prepare("SELECT period_key FROM board_meta WHERE dirty = 1").all()
    ).results.map((r) => r.period_key);
    expect(keys).toEqual(["day:2026-12-02"]);
    const again = await readFeed(env.DB, NOW);
    expect(again).toMatchObject({ marked: 0, done: true });
    await env.DB.prepare("DELETE FROM indexed_txs").run();
    await play(randomAddress(), 1, 5, T0);
    const reset = await readFeed(env.DB, NOW);
    expect(reset.done).toBe(false);
    expect(await env.DB.prepare("SELECT * FROM board_cursor").first()).toBeNull();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM board_days").first()).toEqual({ n: 0 });
  });

  it("throttles each board, days first, and holds back boards whose days aren't read yet", async () => {
    await play(randomAddress(), 4, 5, T0);
    await readFeed(env.DB, NOW);
    expect(await rebuildDue(env.DB, NOW, 2)).toEqual(["day:2026-12-02"]);
    // The day's change marked the week, month and all-time boards dirty.
    expect(await rebuildDue(env.DB, NOW, 2)).toEqual(["week:2026-11-30", "month:2026-12"]);
    expect(await rebuildDue(env.DB, NOW, 2)).toEqual(["all"]);
    expect(await rebuildDue(env.DB, NOW, 10)).toEqual([]);
    await play(randomAddress(), 1, 5, T0 + 7200);
    await readFeed(env.DB, NOW + 60);
    expect(await rebuildDue(env.DB, NOW + 60, 10)).toEqual([]); // the day: 5 minutes apart
    expect(await rebuildDue(env.DB, NOW + 300, 10)).toEqual(["day:2026-12-02"]);
    expect(await rebuildDue(env.DB, NOW + 310, 10)).toEqual([]); // the rest: 15 minutes apart
    expect((await rebuildDue(env.DB, NOW + 900, 10)).sort()).toEqual([
      "all",
      "month:2026-12",
      "week:2026-11-30",
    ]);
  });

  it("reads one missing day before building a week, and refreshes open boards hourly", async () => {
    // History the job never saw (no feed): a week board needs both days read first.
    await play(randomAddress(), 4, 5, T0 - 86_400);
    await play(randomAddress(), 4, 5, T0);
    await env.DB.prepare(
      "INSERT INTO board_meta (scope, period_key, dirty, dirty_since, marked_at) VALUES ('global', ?, 1, 1, 1)",
    )
      .bind(periodAt("week", T0).key)
      .run();
    // One board per slot: the week asks for each unread day, then builds itself. The days it
    // pulled in have never had a board, so they get one too.
    const order: string[] = [];
    for (let i = 0; i < 8; i++) order.push(...(await rebuildDue(env.DB, NOW, 1)));
    expect(order.filter((k) => k.startsWith("week:"))).toEqual(["week:2026-11-30"]);
    expect(order.indexOf("week:2026-11-30")).toBeGreaterThan(order.indexOf("day:2026-12-02"));
    expect((await boardRows(GLOBAL, "week:2026-11-30")).length).toBeGreaterThan(0);
    expect((await boardRows(GLOBAL, "day:2026-12-01")).length).toBeGreaterThan(0);
    // An hour later the open boards run again even with no change.
    const later = await rebuildDue(env.DB, NOW + 3601, 10);
    expect(later).toContain("week:2026-11-30");
  });

  it("opting out takes the wallet off the open boards at the next tick", async () => {
    const [a, b] = [randomAddress(), randomAddress()];
    await play(a, 4, 5, T0);
    await play(b, 4, 4, T0);
    await readFeed(env.DB, NOW);
    await rebuildDue(env.DB, NOW, 10);
    expect(new Set((await boardRows(GLOBAL, DAY.key)).map((r) => r.wallet))).toEqual(
      new Set([a, b]),
    );
    await profile(a, { hide: true });
    await rebuildDue(env.DB, NOW + 301, 10);
    expect(new Set((await boardRows(GLOBAL, DAY.key)).map((r) => r.wallet))).toEqual(new Set([b]));
  });
});

describe("leaderboard API", () => {
  beforeEach(resetBoards);

  const board = async (path: string, init?: Parameters<typeof lb>[1]) =>
    (await (await lb(`/api/v1/leaderboards/${path}`, init)).json()) as {
      items: Record<string, unknown>[];
      nextCursor: string | null;
      stale: boolean;
      computedAt: number | null;
    };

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

  it("refuses unknown scopes, periods and metrics, and periods outside the game", async () => {
    const future = periodAt("day", Math.floor(Date.now() / 1000) + 3 * 86_400).key;
    const ancient = periodAt("day", EARLIEST - 86_400).key;
    for (const path of [
      "planet/daily",
      "global/yearly",
      "global/daily?metric=luck",
      "global/all?metric=improved",
      `global/${future}`,
      `global/${ancient}`,
    ]) {
      expect((await lb(`/api/v1/leaderboards/${path}`)).status).toBe(400);
    }
    // A scope nobody built answers empty (and is remembered, so repeats don't reach D1).
    const unknown = await board("tournament:nobody/daily");
    expect(unknown).toMatchObject({ items: [], computedAt: null });
  });

  it("pages rows with a cursor that survives a rebuild, sends an ETag and answers 304", async () => {
    for (let i = 0; i < 5; i++) await play(randomAddress(), 4, 5 - (i % 3), T0 + i * 60);
    await build(DAY, NOW);
    const res = await lb(`/api/v1/leaderboards/global/${DAY.key}?limit=2`);
    const body = (await res.json()) as {
      items: { rank: number; wallet: string }[];
      nextCursor: string;
    };
    expect(body.items.map((r) => r.rank)).toEqual([1, 2]);
    // A new leader appears before page two is fetched.
    const leader = randomAddress();
    await play(leader, 6, 5, T0 + 600);
    await build(DAY, NOW + 600);
    clearBoardCache();
    const next = (await (
      await lb(`/api/v1/leaderboards/global/${DAY.key}?limit=2&cursor=${body.nextCursor}`)
    ).json()) as { items: { rank: number; wallet: string }[] };
    // Continues after the last row page one showed: no repeats, ranks counted from the new order.
    const seen = new Set(body.items.map((r) => r.wallet));
    expect(next.items.some((r) => seen.has(r.wallet))).toBe(false);
    expect(next.items.map((r) => r.rank)).toEqual([4, 5]);
    expect((await lb(`/api/v1/leaderboards/global/${DAY.key}?limit=2&cursor=junk`)).status).toBe(
      400,
    );
    const etag = res.headers.get("etag") as string;
    expect(etag).toMatch(/^W\/"lb-/);
    clearBoardCache();
    await build(DAY, NOW + 1200); // nothing changed
    const again = await lb(`/api/v1/leaderboards/global/${DAY.key}?limit=2`, {
      headers: {
        "if-none-match": (await lb(`/api/v1/leaderboards/global/${DAY.key}?limit=2`)).headers.get(
          "etag",
        ) as string,
      },
    });
    expect(again.status).toBe(304);
  });

  it("pages through tied rows with a cursor that carries no wallet", async () => {
    const ws = Array.from({ length: 5 }, randomAddress);
    for (const [i, w] of ws.entries()) await play(w, 4, 4, T0 + i * 10);
    // The row page one ends on is a hidden wallet, then a private profile.
    await profile(ws[1] as string, { handle: "ghost", walletHidden: true });
    await profile(ws[3] as string, { handle: "secret", private: true });
    await build(DAY, NOW);
    const seen: number[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 6; page++) {
      const body: Awaited<ReturnType<typeof board>> = await board(
        `global/${DAY.key}?limit=2${cursor ? `&cursor=${cursor}` : ""}`,
      );
      seen.push(...body.items.map((r) => r.rank as number));
      cursor = body.nextCursor;
      if (cursor) {
        const decoded = atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
        for (const w of ws) expect(decoded).not.toContain(w);
        expect(JSON.parse(decoded)).toHaveLength(3);
      } else break;
    }
    expect(seen).toEqual([1, 2, 3, 4, 5]);
  });

  it("shows a privacy change at once, not after the board cache expires", async () => {
    const a = randomAddress();
    await play(a, 4, 5, T0);
    await build(DAY, NOW);
    expect((await board(`global/${DAY.key}`)).items[0]).toMatchObject({ wallet: a });
    await env.DB.prepare(
      "INSERT OR REPLACE INTO profiles (wallet, handle, handle_key, wallet_visibility, profile_visibility, hide_from_boards, created_at, updated_at) VALUES (?, 'ace', 'ace', 'hidden', 'private', 0, 1, 2)",
    )
      .bind(a)
      .run();
    forgetCard(a); // what the profile routes do on a save
    const after = (await board(`global/${DAY.key}`)).items[0];
    expect(after).toMatchObject({ wallet: null, handle: null, href: null });
    await env.DB.prepare("UPDATE profiles SET hide_from_boards = 1 WHERE wallet = ?").bind(a).run();
    forgetCard(a);
    expect((await board(`global/${DAY.key}`)).items).toHaveLength(0);
  });

  it("flags a stale snapshot", async () => {
    await play(randomAddress(), 4, 5, T0);
    await build(DAY, NOW);
    const old = Math.floor(Date.now() / 1000) - 7200;
    await env.DB.prepare(
      "UPDATE board_meta SET dirty = 1, dirty_since = ?, marked_at = ? WHERE period_key = ?",
    )
      .bind(old, old, DAY.key)
      .run();
    const body = await board(`global/${DAY.key}`);
    expect(body.stale).toBe(true);
    expect(body.items).toHaveLength(1);
  });

  it("shows handles from public profiles", async () => {
    const a = randomAddress();
    await play(a, 4, 5, T0);
    await profile(a, { handle: "ace", displayName: "Ace" });
    await build(DAY, NOW);
    const body = await board(`global/${DAY.key}`);
    expect(body.items[0]).toMatchObject({
      handle: "ace",
      displayName: "Ace",
      wallet: a,
      href: "/u/ace",
      accuracy: 1,
    });
  });

  it("never sends a hidden wallet, a private profile or an opted-out player", async () => {
    const [stealth, secret, shy, plain] = [
      randomAddress(),
      randomAddress(),
      randomAddress(),
      randomAddress(),
    ] as [string, string, string, string];
    for (const w of [stealth, secret, shy, plain]) await play(w, 4, 4, T0);
    await profile(stealth, { handle: "stealth", walletHidden: true });
    await profile(secret, { handle: "secret", displayName: "Secret", private: true });
    await profile(shy, { handle: "shy", hide: true });
    await build(DAY, NOW);
    const res = await lb(`/api/v1/leaderboards/global/${DAY.key}`);
    const text = await res.text();
    for (const hidden of [stealth, secret, shy]) expect(text).not.toContain(hidden);
    expect(text).not.toContain("shy");
    expect(text).not.toContain("secret");
    const items = (JSON.parse(text) as { items: Record<string, unknown>[] }).items;
    expect(items).toHaveLength(3); // the opted-out player is skipped
    expect(items.find((r) => r.handle === "stealth")).toMatchObject({
      wallet: null,
      href: "/u/stealth",
    });
    const priv = items.find((r) => r.handle === null && r.wallet === null);
    expect(priv).toMatchObject({ displayName: null, avatar: null, href: null });
    expect(items.find((r) => r.wallet === plain)).toBeTruthy();
  });

  it("changes the ETag when a profile's privacy changes", async () => {
    const a = randomAddress();
    await play(a, 4, 5, T0);
    await profile(a, { handle: "ace" });
    await build(DAY, NOW);
    const first = (await lb(`/api/v1/leaderboards/global/${DAY.key}`)).headers.get("etag");
    await profile(a, { handle: "ace", walletHidden: true }); // clears the caches like an edit does
    const second = (await lb(`/api/v1/leaderboards/global/${DAY.key}`)).headers.get("etag");
    expect(second).not.toBe(first);
  });
});

describe("my rank", () => {
  beforeEach(resetBoards);

  const me = async (wallet: string, qs = "") =>
    (await (
      await lb(`/api/v1/leaderboards/global/${DAY.key}/me${qs}`, {
        cookie: await sessionFor(wallet),
      })
    ).json()) as Record<string, unknown>;

  it("needs a session", async () => {
    expect((await lb(`/api/v1/leaderboards/global/${DAY.key}/me`)).status).toBe(401);
  });

  it("is exact in the top 200 and tells a newcomer how many calls are left", async () => {
    const [a, b, c] = [randomAddress(), randomAddress(), randomAddress()];
    await play(a, 4, 5, T0);
    await play(c, 4, 4, T0);
    await play(b, 2, 5, T0);
    await build(DAY, NOW);
    expect(await me(a)).toMatchObject({ rank: 1, inTop: true, approx: false });
    expect(await me(c)).toMatchObject({ rank: 2, inTop: true });
    expect(await me(b)).toMatchObject({ rank: null, calls: 10, callsNeeded: 10, approx: false });
  });

  it("beyond 200: approx where it can't be counted, counted like the board where it can", async () => {
    const day = DAY.key.slice(4);
    const others = Array.from({ length: 205 }, randomAddress);
    const mine = randomAddress();
    const sneaky = randomAddress();
    await play(mine, 4, 3, T0); // 12/20
    await refreshDay(env.DB, DAY.start, NOW);
    await env.DB.batch([
      ...others.map((w) =>
        env.DB.prepare(
          `INSERT INTO board_entries (scope, period_key, metric, wallet, score, last_slot, calls, correct,
             tickets, perfect, streak, updated_at) VALUES ('global', ?, 'accuracy', ?, 0.9, 0, 20, 20, 4, 0, 0, 0)`,
        ).bind(DAY.key, w),
      ),
      // 205 wallets with daily rows: 3 worse than me, 202 better; plus one better who opted out.
      ...[...others, sneaky].map((w, i) =>
        env.DB.prepare("INSERT INTO board_daily VALUES (?, ?, 4, ?, 0, 0, 4, 0, 0, 0)").bind(
          w,
          day,
          i < 3 ? 10 : 18,
        ),
      ),
      // Tied with me (12/20, 4 tickets): two with an earlier last ticket are ahead, one later is behind.
      ...[
        [0, "tie-a"],
        [0, "tie-b"],
        [99_999_999_999, "tie-c"],
      ].map(([slot, w]) =>
        env.DB.prepare("INSERT INTO board_daily VALUES (?, ?, 4, 12, 0, ?, 4, 0, 0, 0)").bind(
          w,
          day,
          slot,
        ),
      ),
      env.DB.prepare(
        "INSERT INTO board_meta (scope, period_key, computed_at, row_count, eligible) VALUES ('global', ?, ?, 200, 206)",
      ).bind(DAY.key, NOW),
    ]);
    await profile(sneaky, { hide: true });
    // The streak board can't be counted from daily totals.
    expect(await me(mine, "?metric=streak")).toMatchObject({
      rank: null,
      approx: true,
      beyond: 200,
      outOf: 206,
    });
    // 202 wallets with 18/20 beat 12/20, and so do the 2 tied ones whose last ticket came first.
    // The 3 with 10/20, the later tie and the opted-out one don't count.
    expect(await me(mine)).toMatchObject({ rank: 205, approx: false, inTop: false });
  });

  it("limits how often one wallet can ask", async () => {
    const w = randomAddress();
    const cookie = await sessionFor(w);
    const codes: number[] = [];
    for (let i = 0; i < 32; i++)
      codes.push((await lb(`/api/v1/leaderboards/global/${DAY.key}/me`, { cookie })).status);
    expect(codes.slice(0, 30).every((c) => c === 200)).toBe(true);
    expect(codes.slice(30)).toEqual([429, 429]);
  });

  it("lists flagged tails and takes an appeal from the flagged wallet only", async () => {
    const [w, p, other] = [randomAddress(), randomAddress(), randomAddress()];
    await env.DB.prepare(
      "INSERT INTO board_flags (wallet, related, reason, evidence, created_at) VALUES (?, ?, 'single_poster', '{}', 1)",
    )
      .bind(w, p)
      .run();
    const mine = await me(w);
    const flags = mine.excludedTails as { id: number; reason: string }[];
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ reason: "single_poster", status: "open" });
    // Never the other wallet: it may have hidden itself.
    expect(JSON.stringify(mine.excludedTails)).not.toContain(p);
    const url = `/api/v1/leaderboards/flags/${flags[0]?.id}/appeal`;
    expect((await lb(url, { cookie: await sessionFor(other), body: { note: "hi" } })).status).toBe(
      404,
    );
    expect(
      (
        await lb(url, {
          cookie: await sessionFor(w),
          body: { note: "I follow them, we aren't the same person" },
        })
      ).status,
    ).toBe(200);
    const row = await env.DB.prepare("SELECT appeal_note FROM board_flags").first();
    expect(row).toEqual({ appeal_note: "I follow them, we aren't the same person" });
  });
});

describe("flag review", () => {
  beforeEach(resetBoards);
  const admin = randomAddress();
  const as = async () => ({
    cookie: await sessionFor(admin),
    env: { FEATURE_LEADERBOARDS: "on", ADMIN_WALLETS: `x, ${admin}` },
  });

  it("is for admins only", async () => {
    const someone = await sessionFor(randomAddress());
    expect((await lb("/api/v1/admin/leaderboards/flags", { cookie: someone })).status).toBe(403);
    expect((await lb("/api/v1/admin/leaderboards/flags", await as())).status).toBe(200);
  });

  it("clearing a flag brings the tails back on closed boards too", async () => {
    const [poster, tailer] = [randomAddress(), randomAddress()];
    const old = Date.UTC(2026, 10, 15, 12) / 1000; // a closed day in November
    for (let i = 0; i < 5; i++) {
      await settledVault(old + i * 900, [
        { owner: poster, right: 4, picks: 0b11110 },
        { owner: tailer, right: 4, picks: 0b11110, poster },
        { owner: tailer, right: 3 },
      ]);
    }
    await env.DB.prepare(
      "INSERT INTO board_flags (wallet, related, reason, evidence, created_at) VALUES (?, ?, 'single_poster', '{\"tickets\":5}', 1)",
    )
      .bind(tailer, poster)
      .run();
    const open = (["day", "week", "month", "all"] as const).map((k) => periodAt(k, old));
    for (const p of open) await build(p, NOW);
    const countOf = async (key: string) =>
      (
        (await boardRows(GLOBAL, key)).find(
          (r) => r.metric === "volume" && r.wallet === tailer,
        ) as { score: number }
      ).score;
    // the 5 tails are left out everywhere, the 5 own tickets count
    for (const p of open) expect(await countOf(p.key), p.key).toBe(5);
    const list = (await (await lb("/api/v1/admin/leaderboards/flags", await as())).json()) as {
      items: { id: number; evidence: unknown }[];
    };
    expect(list.items[0]?.evidence).toEqual({ tickets: 5 });
    const res = await lb(`/api/v1/admin/leaderboards/flags/${list.items[0]?.id}`, {
      ...(await as()),
      body: { status: "cleared" },
    });
    expect(res.status).toBe(200);
    expect(await env.DB.prepare("SELECT status, reviewed_by FROM board_flags").first()).toEqual({
      status: "cleared",
      reviewed_by: admin,
    });
    // The closed day is marked dirty. The job reads it again, and its change marks the week,
    // month and all-time boards holding it dirty; they rebuild one tick later.
    const dirty = (
      await env.DB.prepare("SELECT period_key FROM board_meta WHERE dirty = 1").all()
    ).results.map((r) => r.period_key);
    expect(dirty).toContain(open[0]?.key);
    expect(await rebuildDue(env.DB, NOW + 901, 1)).toEqual([open[0]?.key]);
    expect(await countOf(open[0]?.key as string)).toBe(10);
    expect(await countOf(open[1]?.key as string)).toBe(5);
    for (let i = 0; i < 3; i++) await rebuildDue(env.DB, NOW + 902 + i, 1);
    for (const p of open) expect(await countOf(p.key), p.key).toBe(10);
  });
});
