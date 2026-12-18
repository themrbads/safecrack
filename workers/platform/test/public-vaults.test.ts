// Public API: vault routes (list, detail, result, crowd), the sandbox, paging and cache headers.
import { env } from "cloudflare:test";
import { SANDBOX_VAULTS } from "@safecrack/shared/public-fixtures";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetPublicReaders } from "../src/public/vaults";
import { errorOf } from "./helpers";
import { insertRounds, makeRounds, ROUND_SECS } from "./insights-helpers";
import {
  developerWith,
  type Json,
  makeKey,
  pubGet,
  resetPublicApi,
  withEnv,
} from "./public-helpers";
import { type PublicSeed, rollAll, seedVaults } from "./public-seed";

let seed: PublicSeed;
let key: string;
let testKey: string;

beforeEach(async () => {
  await resetPublicApi();
  seed = await seedVaults(12);
  const dev = await developerWith();
  key = (await makeKey(dev.cookie)).key;
  testKey = (await makeKey(dev.cookie, { kind: "test" })).key;
});

const list = async (qs = "", k = key) => {
  const res = await pubGet(`/vaults${qs}`, k);
  expect(res.status).toBe(200);
  return (await res.json()) as Json;
};

describe("GET /vaults", () => {
  it("lists newest first with the public shape", async () => {
    const body = await list("?limit=5");
    expect(body.data).toHaveLength(5);
    expect(body.next).toBeTypeOf("string");
    const locks = body.data.map((v: Json) => v.lockTs);
    expect(locks).toEqual([...locks].sort((a, b) => b - a));
    const v = body.data[0];
    expect(Object.keys(v).sort()).toEqual(
      [
        "address",
        "pool",
        "roundId",
        "mode",
        "status",
        "lockTs",
        "endTs",
        "stake",
        "tickets",
        "questions",
      ].sort(),
    );
    expect(v.questions).toHaveLength(5);
    expect(v.stake).toBe("5000000");
    expect(v.questions[0]).toEqual({ n: 1, label: "SOL ends higher", asset: "SOL" });
  });

  it("filters by status and names an open vault active", async () => {
    const active = await list("?status=active");
    expect(active.data).toHaveLength(1);
    expect(active.data[0].status).toBe("active");
    const settled = await list("?status=settled&limit=100");
    expect(settled.data.length).toBeGreaterThan(5);
    expect(settled.data.every((v: Json) => v.status === "settled")).toBe(true);
  });

  it("pages with a cursor that stays put when newer vaults are inserted", async () => {
    const first = await list("?limit=4");
    // A newer vault lands (and rolls up) between page 1 and page 2.
    await insertRounds(makeRounds(1, { seed: 99, first: 500, wallets: [seed.publicWallet] }));
    await rollAll();
    const second = await list(`?limit=4&cursor=${first.next}`);
    const all = await list("?limit=100");
    const ids = all.data.map((v: Json) => v.address);
    const afterFirst = ids.slice(ids.indexOf(first.data[3].address) + 1);
    expect(second.data.map((v: Json) => v.address)).toEqual(afterFirst.slice(0, 4));
    expect(new Set([...first.data, ...second.data].map((v: Json) => v.address)).size).toBe(8);
  });

  it("lists the next slot of each pool as upcoming", async () => {
    const last = seed.rounds[seed.rounds.length - 1];
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(((last?.lockTs ?? 0) - 100) * 1000);
      const body = await list("?status=upcoming");
      expect(body.data).toHaveLength(1);
      expect(body.data[0]).toMatchObject({
        status: "upcoming",
        address: null,
        roundId: null,
        lockTs: (last?.lockTs ?? 0) + ROUND_SECS,
        tickets: 0,
      });
      expect(body.next).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects bad input with the shared error shape", async () => {
    for (const qs of ["?limit=101", "?status=nope", "?cursor=%25%25"]) {
      const res = await pubGet(`/vaults${qs}`, key);
      expect(res.status).toBe(400);
      expect((await errorOf(res)).code).toBe("bad_request");
    }
  });

  it("is 404 with the flag off", async () => {
    const res = await withEnv("/api/v1/public/vaults", { FEATURE_PUBLIC_API: "off" });
    expect(res.status).toBe(404);
  });
});

describe("one vault", () => {
  const settledRound = () => {
    const r = seed.rounds.find((x) => x.state === 1);
    if (!r) throw new Error("seed has no settled round");
    return r;
  };

  it("reads a settled vault by address or numeric id", async () => {
    const r = settledRound();
    const byAddress = (await (await pubGet(`/vaults/${r.address}`, key)).json()) as Json;
    const byId = (await (await pubGet(`/vaults/${r.roundId}`, key)).json()) as Json;
    expect(byId).toEqual(byAddress);
    expect(byAddress).toMatchObject({
      address: r.address,
      roundId: String(r.roundId),
      status: "settled",
      tickets: r.tickets.length,
    });
    expect(byAddress.result).toMatch(/^[YN]{5}$/);
    expect(byAddress.prices.map((p: Json) => p.asset)).toEqual(["SOL", "BTC"]);
    expect(byAddress.prices[0].start.expo).toBe(-8);
  });

  it("gives the answers and the crowd split", async () => {
    const r = settledRound();
    const res = (await (await pubGet(`/vaults/${r.address}/result`, key)).json()) as Json;
    expect(res.answers).toHaveLength(5);
    expect(res.answers.map((a: Json) => (a.answer === "yes" ? "Y" : "N")).join("")).toBe(
      res.result,
    );
    const crowd = (await (await pubGet(`/vaults/${r.address}/crowd`, key)).json()) as Json;
    expect(crowd.tickets).toBe(r.tickets.length);
    expect(crowd.legs).toHaveLength(5);
    for (const l of crowd.legs) expect(l.yes + l.no).toBe(r.tickets.length);
    expect(crowd.crowdWrong).toBeTypeOf("boolean");
  });

  it("sends no per-player data: counts only", async () => {
    const r = settledRound();
    for (const path of ["", "/result", "/crowd"]) {
      const text = await (await pubGet(`/vaults/${r.address}${path}`, key)).text();
      expect(text).not.toMatch(/"(mine|owner|wallet|picks|poster|payout)/i);
    }
  });

  it("answers 404 for an unknown vault, 400 for a malformed id", async () => {
    expect((await pubGet("/vaults/424242", key)).status).toBe(404);
    expect((await pubGet("/vaults/not-an-id!", key)).status).toBe(400);
  });

  it("caches a settled vault for good and an open one for seconds, with ETag and 304", async () => {
    const r = settledRound();
    const open = seed.rounds[seed.rounds.length - 1];
    const a = await pubGet(`/vaults/${r.address}`, key);
    expect(a.headers.get("cache-control")).toContain("immutable");
    const etag = a.headers.get("etag") as string;
    expect(etag).toBeTruthy();
    await a.text();
    const b = await pubGet(`/vaults/${r.address}`, key, { "if-none-match": etag });
    expect(b.status).toBe(304);
    const o = await pubGet(`/vaults/${open?.address}`, key);
    expect(o.headers.get("cache-control")).toContain("private");
    expect(o.headers.get("vary")?.toLowerCase()).toContain("authorization");
    // Without a key the answer may sit in a shared cache for a few seconds.
    const anon = await pubGet(`/vaults/${open?.address}`, undefined, {
      "cf-connecting-ip": "10.77.0.1",
    });
    expect(anon.headers.get("cache-control")).toContain("s-maxage=5");
  });

  it("reads a round the rollup has not reached yet from rounds directly", async () => {
    const [fresh] = makeRounds(1, { seed: 5, first: 700, wallets: [seed.publicWallet] });
    if (!fresh) throw new Error("no round");
    await insertRounds([fresh]);
    const res = await pubGet(`/vaults/${fresh.address}`, key);
    // Not in round_crowd yet: the numeric lookup misses, the address lookup works.
    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).mode).toBe("classic");
  });
});

describe("sandbox key", () => {
  beforeEach(async () => {
    // Empty database: a sandbox key must not need a single row.
    await env.DB.batch(
      ["round_crowd", "rounds", "pools"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
    );
    resetPublicReaders();
  });

  it("answers every vault route from fixtures with an empty database", async () => {
    const l = (await (await pubGet("/vaults", testKey)).json()) as Json;
    expect(l.data.map((v: Json) => v.roundId)).toEqual(SANDBOX_VAULTS.map((v) => v.roundId));
    const settled = SANDBOX_VAULTS.find((v) => v.status === "settled");
    const d = (await (await pubGet(`/vaults/${settled?.roundId}`, testKey)).json()) as Json;
    expect(d.result).toBe("YNYYN");
    const r = (await (await pubGet(`/vaults/${settled?.address}/result`, testKey)).json()) as Json;
    expect(r.answers[1].answer).toBe("no");
    const c = (await (await pubGet(`/vaults/${settled?.address}/crowd`, testKey)).json()) as Json;
    expect(c.legs).toHaveLength(5);
    const up = (await (await pubGet("/vaults?status=upcoming", testKey)).json()) as Json;
    expect(up.data[0].status).toBe("upcoming");
    expect((await pubGet("/vaults/nope-9", testKey)).status).toBe(400);
    expect((await pubGet("/vaults/1234", testKey)).status).toBe(404);
  });

  it("is deterministic and pages", async () => {
    const a = await (await pubGet("/vaults?limit=2", testKey)).text();
    const b = await (await pubGet("/vaults?limit=2", testKey)).text();
    expect(a).toBe(b);
    const body = JSON.parse(a) as Json;
    expect(body.data).toHaveLength(2);
    const rest = (await (
      await pubGet(`/vaults?limit=2&cursor=${body.next}`, testKey)
    ).json()) as Json;
    expect(rest.data).toHaveLength(1);
    expect(rest.next).toBeNull();
  });
});
