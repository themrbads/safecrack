// Insights (workstream: insights): crowd rollups, crowd math, compare, history search, exports.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { bucketOf, curveOf, majorityScore, pct, shiftOf, splitOf } from "../src/insights/crowd";
import { csvField, csvLine } from "../src/insights/exports";
import { CHUNK_ROUNDS, resetCrowdRollup, runCrowdRollup } from "../src/insights/rollup";
import type { Env } from "../src/lib/env";
import { api, BASE, errorOf, randomAddress } from "./helpers";
import {
  insertPool,
  insertRounds,
  makeRounds,
  POOL,
  ROUND_SECS,
  resetAll,
  rollupSnapshot,
  type SeedRound,
  sessionFor,
  T0,
} from "./insights-helpers";

const NOW = T0 + 40 * 86_400;

/** Run the job until it has nothing left to do. */
async function settle(db: D1Database = env.DB, now = NOW) {
  for (let i = 0; i < 500; i++) {
    const r = await runCrowdRollup(db, now, { sweep: true });
    if (r.rounds === 0 && r.backfillDone) return;
  }
  throw new Error("rollup never settled");
}

let ipN = 0;
const get = (path: string, init: { cookie?: string; headers?: Record<string, string> } = {}) =>
  api(path, {
    ...init,
    headers: {
      "cf-connecting-ip": `10.7.${Math.floor(++ipN / 250)}.${ipN % 250}`,
      ...init.headers,
    },
  });

beforeEach(async () => {
  await resetAll();
  await insertPool();
});

describe("crowd math", () => {
  it("gives null percentages for a leg with no tickets, 0 for a leg nobody said yes on", () => {
    const empty = splitOf(new Array(32).fill(0));
    expect(empty.tickets).toBe(0);
    expect(empty.decidedMask).toBe(0);
    expect(pct(0, 0)).toBeNull();
    const allNo = new Array(32).fill(0);
    allNo[0] = 3; // three tickets, all "no" on every leg
    const s = splitOf(allNo);
    expect(s.yes).toEqual([0, 0, 0, 0, 0]);
    expect(pct(s.yes[0] as number, s.tickets)).toBe(0);
    expect(s.majorityMask).toBe(0);
    expect(s.decidedMask).toBe(0b11111);
    expect(s.consensusMask).toBe(0b11111);
  });

  it("labels a 50/50 leg a tie and leaves it out of the majority's record", () => {
    const counts = new Array(32).fill(0);
    counts[0b00001] = 1; // yes on leg 1
    counts[0b00000] = 1; // no on leg 1
    const s = splitOf(counts);
    expect(s.yes[0]).toBe(1);
    expect(s.decidedMask & 1).toBe(0); // tie
    expect(s.decidedMask >> 1).toBe(0b1111); // the other legs: both said no
    const score = majorityScore(s, 0b00001);
    expect(score.calls).toBe(4);
    expect(score.right).toBe(4);
    expect(score.wrong).toBe(false);
  });

  it("puts sentiment buckets on the right side of the lock edge", () => {
    const lock = 10_000;
    expect(bucketOf(lock, lock)).toBe(0); // at lock (clock skew)
    expect(bucketOf(lock, lock + 5)).toBe(0); // after lock
    expect(bucketOf(lock, lock - 1)).toBe(2); // the last second
    expect(bucketOf(lock, lock - 120)).toBe(2);
    expect(bucketOf(lock, lock - 121)).toBe(4);
    expect(bucketOf(lock, lock - 1800)).toBe(30);
    expect(bucketOf(lock, lock - 99_999)).toBe(30); // capped
  });

  it("builds a cumulative curve and the early/late shift", () => {
    const buckets = [
      { bucket: 30, tickets: 2, yes: [2, 0, 0, 0, 0] },
      { bucket: 2, tickets: 2, yes: [0, 2, 0, 0, 0] },
    ];
    const curve = curveOf(buckets);
    expect(curve.map((p) => p.minutesBefore)).toEqual([28, 0]);
    expect(curve[1]?.yesPct).toEqual([50, 50, 0, 0, 0]);
    expect(shiftOf(buckets).shift).toEqual([-100, 100, 0, 0, 0]);
    expect(shiftOf([buckets[1] as (typeof buckets)[number]]).shift).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("escapes CSV fields: quotes, commas, newlines and formulas", () => {
    expect(csvField('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvField("two\nlines")).toBe('"two\nlines"');
    expect(csvField("=HYPERLINK(1)")).toBe(`"'=HYPERLINK(1)"`);
    expect(csvField(-42)).toBe("-42");
    expect(csvField(null)).toBe("");
    expect(csvField(true)).toBe("true");
    expect(csvLine(["a", 1, null])).toBe("a,1,\r\n");
  });
});

describe("crowd rollup job", () => {
  it("matches a direct count from tickets for 10 sampled rounds", async () => {
    const rounds = makeRounds(40, { seed: 7 });
    await insertRounds(rounds);
    await settle();
    const sample = rounds.filter((_, i) => i % 4 === 0).slice(0, 10);
    expect(sample).toHaveLength(10);
    for (const r of sample) {
      const direct = await env.DB.prepare(
        `SELECT COUNT(*) AS n, ${[0, 1, 2, 3, 4].map((i) => `COALESCE(SUM((picks >> ${i}) & 1), 0) AS y${i}`).join(", ")}
         FROM tickets WHERE round = ?`,
      )
        .bind(r.address)
        .first<Record<string, number>>();
      const row = await env.DB.prepare(
        "SELECT tickets, yes, state FROM round_crowd WHERE round = ?",
      )
        .bind(r.address)
        .first<{ tickets: number; yes: string; state: number }>();
      expect(row?.tickets).toBe(direct?.n);
      expect(JSON.parse(row?.yes ?? "[]")).toEqual([0, 1, 2, 3, 4].map((i) => direct?.[`y${i}`]));
      if (r.state !== 0) {
        const b = await env.DB.prepare(
          "SELECT COALESCE(SUM(tickets), 0) AS n FROM crowd_buckets WHERE round = ?",
        )
          .bind(r.address)
          .first<{ n: number }>();
        expect(b?.n).toBe(direct?.n);
      }
    }
  });

  it("changes nothing when it runs twice", async () => {
    await insertRounds(makeRounds(25, { seed: 3 }));
    await settle();
    const first = await rollupSnapshot();
    const stamps = await env.DB.prepare(
      "SELECT round, updated_at FROM round_crowd ORDER BY round",
    ).all();
    await resetCursors(); // force every round through again
    await settle(env.DB, NOW + 500);
    expect(await rollupSnapshot()).toEqual(first);
    // No row was rewritten: updated_at only moves when a value changes.
    expect(
      (await env.DB.prepare("SELECT round, updated_at FROM round_crowd ORDER BY round").all())
        .results,
    ).toEqual(stamps.results);
  });

  it("rebuild from scratch equals the incremental result", async () => {
    const rounds = makeRounds(30, { seed: 11 });
    await insertRounds(rounds.slice(0, 12));
    await settle();
    await insertRounds(rounds.slice(12)); // arrives later, with events
    await settle();
    const incremental = await rollupSnapshot();
    await resetCrowdRollup(env.DB);
    await settle();
    expect(await rollupSnapshot()).toEqual(incremental);
    expect(incremental.round_crowd).toHaveLength(30);
  });

  it("resumes after failing half-way and ends up equal to a clean run", async () => {
    await insertRounds(makeRounds(3 * CHUNK_ROUNDS + 4, { seed: 5 }));
    await settle();
    const clean = await rollupSnapshot();
    await resetCrowdRollup(env.DB);
    let batches = 0;
    const flaky = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "batch") {
          return (stmts: D1PreparedStatement[]) => {
            if (++batches === 4) throw new Error("D1 went away");
            return target.batch(stmts);
          };
        }
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    await expect(runCrowdRollup(flaky, NOW)).rejects.toThrow("D1 went away");
    const partial = (await rollupSnapshot()).round_crowd?.length ?? 0;
    expect(partial).toBeGreaterThan(0);
    expect(partial).toBeLessThan(clean.round_crowd?.length ?? 0);
    await settle();
    expect(await rollupSnapshot()).toEqual(clean);
  });

  it("catches up on a lock time the indexer filled in later, without an event", async () => {
    const [r] = makeRounds(2, { seed: 9 });
    const round = r as SeedRound;
    await insertRounds([round]);
    await env.DB.prepare("UPDATE rounds SET lock_ts = 0 WHERE address = ?")
      .bind(round.address)
      .run();
    await settle();
    expect(
      (
        await env.DB.prepare("SELECT lock_ts FROM round_crowd WHERE round = ?")
          .bind(round.address)
          .first()
      )?.lock_ts,
    ).toBeNull();
    await env.DB.prepare("UPDATE rounds SET lock_ts = ? WHERE address = ?")
      .bind(round.lockTs, round.address)
      .run();
    await settle();
    const row = await env.DB.prepare("SELECT lock_ts, day FROM round_crowd WHERE round = ?")
      .bind(round.address)
      .first<{ lock_ts: number; day: string }>();
    expect(row?.lock_ts).toBe(round.lockTs);
    expect(row?.day).toBe(new Date(round.lockTs * 1000).toISOString().slice(0, 10));
  });

  it("counts ties in the daily record but not as majority calls", async () => {
    const lockTs = T0 + 5 * ROUND_SECS;
    const tie: SeedRound = {
      address: randomAddress(),
      roundId: 5,
      lockTs,
      state: 1,
      result: 0b00001,
      tickets: [
        { address: randomAddress(), owner: randomAddress(), picks: 0b00001, entryAt: lockTs - 60 },
        { address: randomAddress(), owner: randomAddress(), picks: 0b00000, entryAt: lockTs - 600 },
      ],
    };
    await insertRounds([tie]);
    await settle();
    const all = await env.DB.prepare(
      "SELECT calls, majority_right, ties, perfect FROM crowd_daily WHERE asset = 'ALL'",
    ).first();
    expect(all).toEqual({ calls: 4, majority_right: 4, ties: 1, perfect: 1 });
    const res = await get(`/api/v1/rounds/${tie.address}`);
    const body = (await res.json()) as { crowd: { legs: { majority: string; yesPct: number }[] } };
    expect(body.crowd.legs[0]).toMatchObject({ majority: "tie", yesPct: 50 });
  });
});

async function resetCursors() {
  await env.DB.prepare("DELETE FROM indexer_cursor WHERE name LIKE 'insights_%'").run();
}

describe("insights API", () => {
  it("answers 404 everywhere while FEATURE_INSIGHTS is off", async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(`${BASE}/api/v1/insights/crowd`) as Parameters<typeof worker.fetch>[0],
      { ...env, FEATURE_INSIGHTS: "off" } as Env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(404);
  });

  it("returns the crowd record by asset and day", async () => {
    await insertRounds(makeRounds(30, { seed: 21 }));
    await settle();
    const res = await get("/api/v1/insights/crowd?days=90");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      rounds: number;
      majority: { correct: number; total: number; pct: number | null };
      minority: { correct: number; total: number };
      byAsset: { asset: string }[];
      daily: unknown[];
    };
    expect(body.rounds).toBeGreaterThan(0);
    expect(body.majority.correct + body.minority.correct).toBe(body.majority.total);
    expect(body.byAsset.map((a) => a.asset).sort()).toEqual(["BTC", "SOL", "pair"]);
    expect(body.daily.length).toBeGreaterThan(0);
  });

  it("searches history: filters, no results, cursor pages", async () => {
    const rounds = makeRounds(30, { seed: 13 });
    await insertRounds(rounds);
    await settle();
    const none = await get("/api/v1/rounds?q=dogecoin");
    expect(await none.json()).toEqual({ items: [], nextCursor: null });
    const nothingInRange = await get("/api/v1/rounds?from=2020-01-01&to=2020-01-02");
    expect(((await nothingInRange.json()) as { items: unknown[] }).items).toEqual([]);

    const seen: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const res = await get(`/api/v1/rounds?q=btc&limit=7${cursor ? `&cursor=${cursor}` : ""}`);
      const page = (await res.json()) as {
        items: { address: string }[];
        nextCursor: string | null;
      };
      seen.push(...page.items.map((i) => i.address));
      cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(30);
    expect(new Set(seen).size).toBe(30);

    const settled = rounds.find((r) => r.state === 1) as SeedRound;
    const pat = [0, 1, 2, 3, 4]
      .map((i) => (((settled.result as number) >> i) & 1 ? "Y" : "N"))
      .join("");
    const byResult = (await (await get(`/api/v1/rounds?result=${pat}&limit=50`)).json()) as {
      items: { result: string }[];
    };
    expect(byResult.items.length).toBeGreaterThan(0);
    expect(byResult.items.every((i) => i.result === pat)).toBe(true);
    const wrong = (await (await get("/api/v1/rounds?crowd=wrong&limit=50")).json()) as {
      items: { crowdWrong: boolean }[];
    };
    expect(wrong.items.every((i) => i.crowdWrong === true)).toBe(true);
    expect((await get("/api/v1/rounds?result=YYY")).status).toBe(400);
    expect((await get("/api/v1/rounds?cursor=nope")).status).toBe(400);
  });

  it("returns a round with its questions, price path, crowd curve and the wallet's ticket", async () => {
    const rounds = makeRounds(6, { seed: 4, maxTickets: 9 });
    const r = rounds.find((x) => x.state === 1 && x.tickets.length > 0) as SeedRound;
    await insertRounds(rounds);
    await settle();
    const owner = r.tickets[0]?.owner as string;
    const res = await get(`/api/v1/rounds/${r.roundId}?pool=${POOL}&wallet=${owner}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      questions: { label: string; asset: string }[];
      prices: { asset: string; moveBps: number }[];
      crowd: { tickets: number; curve: { tickets: number }[] };
      outcome: { result: string };
      mine: { owner?: string }[];
    };
    expect(body.questions.map((q) => q.asset)).toEqual(["SOL", "BTC", "pair", "SOL", "BTC"]);
    expect(body.prices.map((p) => p.asset)).toEqual(["SOL", "BTC"]);
    expect(body.crowd.tickets).toBe(r.tickets.length);
    expect(body.crowd.curve.at(-1)?.tickets).toBe(r.tickets.length);
    expect(body.outcome.result).toMatch(/^[YN]{5}$/);
    expect(body.mine.length).toBe(r.tickets.filter((t) => t.owner === owner).length);
    expect((await get("/api/v1/rounds/99999")).status).toBe(404);
  });

  it("compares a wallet with the crowd, and with other wallets", async () => {
    const a = randomAddress();
    const b = randomAddress();
    const c = randomAddress();
    await insertRounds([
      ...makeRounds(10, { seed: 31, wallets: [a, b], first: 1 }),
      ...makeRounds(10, { seed: 32, wallets: [c], first: 20 }),
    ]);
    await settle();
    const res = await get(
      `/api/v1/insights/compare?wallet=${a}&against=wallets&wallets=${b},${c}&days=90`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      you: { total: number };
      crowd: { total: number };
      withMajority: { total: number };
      againstMajority: { total: number };
      tieCalls: number;
      wallets: { wallet: string; shared: { rounds: number; you: { pct: number | null } } }[];
    };
    expect(body.you.total).toBeGreaterThan(0);
    expect(body.withMajority.total + body.againstMajority.total + body.tieCalls).toBe(
      body.you.total,
    );
    const withC = body.wallets.find((w) => w.wallet === c);
    // a and c never played the same vault
    expect(withC?.shared).toEqual({
      rounds: 0,
      you: { correct: 0, total: 0, pct: null },
      them: { correct: 0, total: 0, pct: null },
    });
    expect(body.wallets.find((w) => w.wallet === b)?.shared.rounds).toBeGreaterThan(0);
  });

  it("rejects 21 wallets, and 'me' without a session", async () => {
    const many = Array.from({ length: 21 }, () => randomAddress()).join(",");
    const res = await get(
      `/api/v1/insights/compare?wallet=${randomAddress()}&against=wallets&wallets=${many}`,
    );
    expect(res.status).toBe(400);
    const me = await get("/api/v1/insights/compare?wallet=me");
    expect(me.status).toBe(401);
    expect((await errorOf(me)).code).toBe("unauthorized");
  });

  it("compares 'me' with a session, and says coming soon for scopes", async () => {
    const wallet = randomAddress();
    const cookie = await sessionFor(wallet);
    const res = await get("/api/v1/insights/compare?wallet=me", { cookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ wallet, rounds: 0, you: { pct: null } });
    const scope = await get("/api/v1/insights/compare?wallet=me&against=scope&scope=followed", {
      cookie,
    });
    expect(await scope.json()).toMatchObject({ comingSoon: true });
  });
});

describe("exports", () => {
  const range = `from=2026-11-01&to=2026-11-30`;

  it("needs a date range and refuses more than 5,000 rows", async () => {
    expect((await get("/api/v1/exports/rounds.csv")).status).toBe(400);
    const over = await get(`/api/v1/exports/rounds.csv?${range}&limit=5001`);
    expect(over.status).toBe(400);
    expect((await errorOf(over)).message).toMatch(/5000/);
    expect((await get(`/api/v1/exports/rounds.csv?from=2026-11-05&to=2026-11-01`)).status).toBe(
      400,
    );
    expect((await get("/api/v1/exports/nope.csv?" + range)).status).toBe(404);
  });

  it("pages through every row with the cursor, no gaps and no duplicates", async () => {
    const rounds = makeRounds(23, { seed: 17 });
    await insertRounds(rounds);
    await settle();
    const seen: string[] = [];
    let cursor = "";
    for (let page = 0; page < 10; page++) {
      const res = await get(
        `/api/v1/exports/rounds.csv?${range}&limit=5${cursor ? `&cursor=${cursor}` : ""}`,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("x-data-license")).toBe("CC0-1.0");
      const lines = (await res.text()).trim().split("\r\n");
      expect(lines[0]?.startsWith("lock_ts,round,round_id,")).toBe(true);
      const rows = lines.slice(1).map((l) => l.split(","));
      seen.push(...rows.map((r) => r[1] as string));
      if (rows.length < 5) break;
      const last = rows[rows.length - 1] as string[];
      cursor = `${last[0]}:${last[1]}`;
    }
    expect(seen).toHaveLength(23);
    expect(new Set(seen).size).toBe(23);
    const sorted = [...rounds].sort((x, y) => x.lockTs - y.lockTs).map((r) => r.address);
    expect(seen).toEqual(sorted);
  });

  it("streams across 500-row chunks and returns next in JSON", async () => {
    // 1,203 rollup rows straight into round_crowd (the export reads only that table).
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < 1203; i++) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO round_crowd (round, pool, round_id, state, lock_ts, day, tickets, yes,
             majority_mask, decided_mask, consensus_mask, updated_at)
           VALUES (?, ?, ?, 0, ?, '2026-11-03', 0, '[0,0,0,0,0]', 0, 0, 0, 0)`,
        ).bind(randomAddress(), POOL, i, T0 + 86_400 + i * 60),
      );
    }
    for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
    const res = await get(`/api/v1/exports/crowd.json?${range}&limit=1100`);
    const body = (await res.json()) as {
      meta: { license: string; indexerCursor: string | null };
      items: { round_id: number; call1_majority: string | null }[];
      rows: number;
      next: string | null;
    };
    expect(body.meta.license).toBe("CC0-1.0");
    expect(body.rows).toBe(1100);
    expect(body.items.map((i) => i.round_id)).toEqual(Array.from({ length: 1100 }, (_, i) => i));
    expect(body.next).toMatch(/^\d+:/);
    const rest = (await (
      await get(`/api/v1/exports/crowd.json?${range}&cursor=${body.next}`)
    ).json()) as {
      rows: number;
      next: string | null;
      items: { round_id: number }[];
    };
    expect(rest.rows).toBe(103);
    expect(rest.next).toBeNull();
    expect(rest.items[0]?.round_id).toBe(1100);
  });

  it("answers 304 to a matching ETag and serves a finished range from the cache", async () => {
    await insertRounds(makeRounds(8, { seed: 2 }));
    await settle();
    const url = `/api/v1/exports/prices.csv?${range}`;
    const first = await get(url);
    const text = await first.text();
    const etag = first.headers.get("etag") as string;
    expect(first.headers.get("cache-control")).toContain("max-age=86400");
    expect(text.split("\r\n")[0]).toBe(
      "lock_ts,round,round_id,sol_start,sol_end,sol_move_bps,btc_start,btc_end,btc_move_bps",
    );
    expect((await get(url, { headers: { "if-none-match": etag } })).status).toBe(304);
    // waitUntil has written the page; serving it again reads one cache row.
    await new Promise((r) => setTimeout(r, 50));
    const cached = await env.DB.prepare("SELECT rows FROM export_cache").first<{ rows: number }>();
    expect(cached?.rows).toBe(8);
    expect(await (await get(url)).text()).toBe(text);
  });

  it("exports my tickets only with a session", async () => {
    expect((await get("/api/v1/exports/me/tickets.csv")).status).toBe(401);
    const wallet = randomAddress();
    await insertRounds(makeRounds(5, { seed: 8, wallets: [wallet] }));
    const res = await get("/api/v1/exports/me/tickets.csv", { cookie: await sessionFor(wallet) });
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split("\r\n");
    expect(lines[0]).toBe(
      "entry_at,ticket,round,round_id,picks,result,score,outcome,payout,poster,entry_sig",
    );
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM tickets WHERE owner = ?")
      .bind(wallet)
      .first<{ n: number }>();
    expect(lines.length - 1).toBe(count?.n);
  });

  it("publishes a data dictionary with the licence", async () => {
    const body = (await (await get("/api/v1/exports/schema")).json()) as {
      license: string;
      datasets: Record<string, { columns: { name: string }[] }>;
    };
    expect(body.license).toBe("CC0-1.0");
    expect(Object.keys(body.datasets)).toEqual(["rounds", "crowd", "prices", "myTickets"]);
  });
});
