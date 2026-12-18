// Public API: the settlement proof (/rounds/:roundId/verify) and the datasets (/datasets).
import { env } from "cloudflare:test";
import { recompute } from "@safecrack/shared/public-verify";
import { SANDBOX_VAULTS } from "@safecrack/shared/public-fixtures";
import { beforeEach, describe, expect, it } from "vitest";
import { CLASSIC_LEGS } from "../src/insights/crowd";
import { errorOf } from "./helpers";
import { ROUND_SECS, T0 } from "./insights-helpers";
import { developerWith, type Json, makeKey, pubGet, resetPublicApi } from "./public-helpers";
import { type PublicSeed, seedVaults } from "./public-seed";

let seed: PublicSeed;
let key: string;
let testKey: string;
let n = 0;

beforeEach(async () => {
  await resetPublicApi();
  seed = await seedVaults(12);
  const dev = await developerWith();
  key = (await makeKey(dev.cookie)).key;
  testKey = (await makeKey(dev.cookie, { kind: "test" })).key;
});

/** Settle a seeded round the way the program does, from its own prices and picks. */
async function settleConsistently(address: string): Promise<void> {
  const prices = (
    await env.DB.prepare(
      "SELECT phase, feed, price, expo, publish_ts FROM price_snapshots WHERE round = ?",
    )
      .bind(address)
      .all<{ phase: number; feed: number; price: string; expo: number; publish_ts: number }>()
  ).results.map((p) => ({
    feed: p.feed,
    phase: p.phase === 0 ? ("start" as const) : ("end" as const),
    price: p.price,
    expo: p.expo,
    publishTs: p.publish_ts,
  }));
  const row = await env.DB.prepare("SELECT pot, pick_counts FROM rounds WHERE address = ?")
    .bind(address)
    .first<{ pot: number; pick_counts: string }>();
  const re = recompute({
    legs: CLASSIC_LEGS,
    prices,
    pickCounts: JSON.parse(row?.pick_counts ?? "[]"),
    pot: BigInt(row?.pot ?? 0),
  });
  await env.DB.prepare(
    `UPDATE rounds SET has_result = 1, result_mask = ?, winners = ?, paid_score = ?, share = ?,
       closed_sig = 'settleSig1111', closed_slot = 4242 WHERE address = ?`,
  )
    .bind(re.resultMask, re.winners, re.paidScore, Number(re.share), address)
    .run();
}

const settledAddress = () => seed.rounds.find((r) => r.state === 1)?.address as string;

describe("GET /rounds/:roundId/verify", () => {
  it("returns the facts and a recomputation that agrees with the program", async () => {
    const address = settledAddress();
    await settleConsistently(address);
    const res = await pubGet(`/rounds/${address}/verify`, key);
    expect(res.status).toBe(200);
    const v = (await res.json()) as Json;
    expect(v.verified).toBe(true);
    expect(v.mismatches).toEqual([]);
    expect(v.settleSignature).toBe("settleSig1111");
    expect(v.settleSlot).toBe(4242);
    expect(v.program).toBe(env.PROGRAM_ID);
    expect(v.legs).toHaveLength(5);
    expect(v.prices).toHaveLength(4);
    expect(v.recomputed.result).toBe(v.onChain.result);
    expect(v.recomputed.winners).toBe(v.onChain.winners);
    const tickets = (v.picks as { count: number }[]).reduce((s, p) => s + p.count, 0);
    const row = await env.DB.prepare("SELECT tickets FROM rounds WHERE address = ?")
      .bind(address)
      .first<{ tickets: number }>();
    expect(tickets).toBe(row?.tickets);
    // Cached for good: nothing about a settled round changes.
    expect(res.headers.get("cache-control")).toContain("immutable");
  });

  it("reports a mismatch when the numbers on chain differ from the recomputation", async () => {
    const address = settledAddress();
    await settleConsistently(address);
    await env.DB.prepare("UPDATE rounds SET result_mask = (result_mask + 1) % 32 WHERE address = ?")
      .bind(address)
      .run();
    const v = (await (await pubGet(`/rounds/${address}/verify`, key)).json()) as Json;
    expect(v.verified).toBe(false);
    expect(v.mismatches).toContain("result");
  });

  it("has no proof for an open round, and 404 for an unknown one", async () => {
    const open = seed.rounds[seed.rounds.length - 1]?.address as string;
    const v = (await (await pubGet(`/rounds/${open}/verify`, key)).json()) as Json;
    expect(v).toMatchObject({ status: "active", verified: null, recomputed: null });
    expect((await pubGet("/rounds/424242/verify", key)).status).toBe(404);
    expect((await pubGet("/rounds/not-an-id!/verify", key)).status).toBe(400);
  });

  it("needs the verify scope", async () => {
    const dev = await developerWith();
    const narrow = (await makeKey(dev.cookie, { scopes: ["vaults:read"] })).key;
    const res = await pubGet(`/rounds/${settledAddress()}/verify`, narrow);
    expect(res.status).toBe(403);
  });

  it("answers a sandbox key from fixtures, and the fixture agrees with itself", async () => {
    const settled = SANDBOX_VAULTS.find((v) => v.status === "settled");
    const res = await pubGet(`/rounds/${settled?.roundId}/verify`, testKey);
    expect(res.status).toBe(200);
    const v = (await res.json()) as Json;
    expect(v.verified).toBe(true);
    expect(v.recomputed.result).toBe(settled?.result);
    expect((await pubGet("/rounds/1/verify", testKey)).status).toBe(404);
  });
});

const RANGE = `from=${T0}&to=${T0 + 14 * ROUND_SECS}`;
const ipFor = () => ({ "cf-connecting-ip": `10.60.${Math.floor(++n / 250)}.${n % 250}` });

describe("GET /datasets", () => {
  it("lists the datasets with their columns and the limits", async () => {
    const body = (await (await pubGet("/datasets", key)).json()) as Json;
    expect(body.datasets.map((d: Json) => d.name)).toEqual(["rounds", "crowd", "prices"]);
    expect(body.maxDays).toBe(30);
    expect(body.maxRows).toBe(2000);
    expect(body.datasets[0].columns.length).toBeGreaterThan(5);
  });

  it("serves CSV, and pages with x-next-cursor without overlap or gaps", async () => {
    const first = await pubGet(`/datasets/rounds.csv?${RANGE}&limit=5`, key);
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toContain("text/csv");
    expect(first.headers.get("x-data-license")).toBe("CC0-1.0");
    const cursor = first.headers.get("x-next-cursor") as string;
    expect(cursor).toBeTruthy();
    const lines = (await first.text()).trim().split("\r\n");
    expect(lines).toHaveLength(6); // header + 5 rows
    const second = await pubGet(
      `/datasets/rounds.csv?${RANGE}&limit=100&cursor=${encodeURIComponent(cursor)}`,
      key,
    );
    const rest = (await second.text()).trim().split("\r\n").slice(1);
    expect(second.headers.get("x-next-cursor")).toBeNull();
    // 12 seeded vaults in all.
    expect(lines.length - 1 + rest.length).toBe(12);
    expect(new Set([...lines.slice(1), ...rest]).size).toBe(12);
  });

  it("serves JSON lines, one object per line, for every dataset", async () => {
    for (const name of ["rounds", "crowd", "prices"]) {
      const res = await pubGet(`/datasets/${name}.jsonl?${RANGE}&limit=3`, key);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("ndjson");
      const rows = (await res.text())
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      expect(rows).toHaveLength(3);
      expect(rows[0]).toHaveProperty("round");
    }
  });

  it("refuses wide ranges, bad cursors, bad dates and anonymous callers", async () => {
    const wide = await pubGet(`/datasets/rounds.csv?from=${T0}&to=${T0 + 31 * 86_400}`, key);
    expect(wide.status).toBe(400);
    expect((await pubGet(`/datasets/rounds.csv?${RANGE}&cursor=nope`, key)).status).toBe(400);
    expect((await pubGet("/datasets/rounds.csv?from=soon&to=later", key)).status).toBe(400);
    expect((await pubGet(`/datasets/rounds.csv?from=${T0 + 5}&to=${T0}`, key)).status).toBe(400);
    expect((await pubGet(`/datasets/rounds.csv?${RANGE}&limit=2001`, key)).status).toBe(400);
    expect((await pubGet(`/datasets/rounds.csv?${RANGE}`, undefined, ipFor())).status).toBe(401);
    expect((await pubGet("/datasets/tickets.csv?from=2026-11-01&to=2026-11-02", key)).status).toBe(
      404,
    );
  });

  it("supports 304 and never lets a shared cache hold a keyed answer", async () => {
    const a = await pubGet(`/datasets/crowd.csv?${RANGE}&limit=4`, key);
    const etag = a.headers.get("etag") as string;
    expect(a.headers.get("cache-control")).toContain("private");
    expect(a.headers.get("vary")?.toLowerCase()).toContain("authorization");
    await a.text();
    const b = await pubGet(`/datasets/crowd.csv?${RANGE}&limit=4`, key, { "if-none-match": etag });
    expect(b.status).toBe(304);
  });

  it("holds no player: no wallet appears in any dataset", async () => {
    for (const name of ["rounds", "crowd", "prices"]) {
      const text = await (await pubGet(`/datasets/${name}.csv?${RANGE}&limit=2000`, key)).text();
      expect(text).not.toContain(seed.hiddenWallet);
      expect(text).not.toContain(seed.privateWallet);
      expect(text).not.toContain(seed.publicWallet);
    }
  });

  it("gives a sandbox key sample rows and reads no D1", async () => {
    const res = await pubGet(`/datasets/rounds.jsonl?${RANGE}`, testKey);
    expect(res.status).toBe(200);
    const row = JSON.parse((await res.text()).trim());
    expect(row.round).toBe(SANDBOX_VAULTS[1]?.address);
    expect((await errorOf(await pubGet("/datasets/nope.csv?from=a&to=b", testKey))).code).toBe(
      "not_found",
    );
  });
});
