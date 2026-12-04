import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { applyTransactions } from "../src/indexer/apply";
import { decodeTransaction } from "../src/indexer/decode";
import { ACCOUNTS, resetDb, TXS } from "./indexer-helpers";

const BASE = "http://example.com/api/v1";
const get = (path: string) => exports.default.fetch(`${BASE}${path}`);
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  exports.default.fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const ADMIN = { authorization: "Bearer test-admin-secret" };
const HELIUS = { authorization: "test-webhook-secret" };
const SPORTS_POOL = "Dvcz3URijYrv5UH9W6S74jFeqGk2K72ULvQw7Xy6Dc2H";

// biome-ignore lint/suspicious/noExplicitAny: response bodies in tests
type Json = any;

beforeEach(resetDb);

describe("Helius webhook", () => {
  it("rejects a missing or wrong secret", async () => {
    expect((await post("/internal/helius", TXS)).status).toBe(401);
    const res = await post("/internal/helius", TXS, { authorization: "nope" });
    expect(res.status).toBe(401);
    expect(((await res.json()) as Json).error.code).toBe("unauthorized");
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM indexed_txs").first("n")).toBe(0);
  });

  it("applies a delivery once, even when Helius retries it", async () => {
    const batch = TXS.slice(0, 10);
    const first = (await (await post("/internal/helius", batch, HELIUS)).json()) as Json;
    expect(first).toEqual({ received: 10, applied: 10, skipped: 0, remaining: 0 });
    const retry = (await (await post("/internal/helius", batch, HELIUS)).json()) as Json;
    expect(retry).toEqual({ received: 10, applied: 0, skipped: 10, remaining: 0 });
  });

  it("ignores transactions that don't touch the program and rejects a non-array body", async () => {
    const other = structuredClone(TXS[0]) as Json;
    other.transaction.message.accountKeys = other.transaction.message.accountKeys.map(
      () => "11111111111111111111111111111111",
    );
    const res = (await (
      await post("/internal/helius", [other, { junk: true }], HELIUS)
    ).json()) as Json;
    expect(res).toEqual({ received: 2, applied: 0, skipped: 0, remaining: 0 });
    expect((await post("/internal/helius", { not: "an array" }, HELIUS)).status).toBe(400);
  });
});

describe("admin endpoints (scripts/reindex.mjs)", () => {
  it("need the admin token", async () => {
    expect((await post("/internal/indexer/reset", {})).status).toBe(401);
    expect((await post("/internal/indexer/reset", {}, { authorization: "Bearer x" })).status).toBe(
      401,
    );
  });

  it("ingest + cursor + verify rebuild the model and prove it matches the chain", async () => {
    for (let i = 0; i < TXS.length; i += 20) {
      const res = await post("/internal/indexer/ingest", { txs: TXS.slice(i, i + 20) }, ADMIN);
      expect(res.status).toBe(200);
    }
    const head = TXS[TXS.length - 1]?.transaction.signatures[0];
    expect(
      (await post("/internal/indexer/cursor", { head, backfillDone: true }, ADMIN)).status,
    ).toBe(200);
    const addrs = (await (
      await exports.default.fetch(`${BASE}/internal/indexer/addresses`, { headers: ADMIN })
    ).json()) as Json;
    expect(addrs.rounds).toHaveLength(3);
    const accounts = Object.fromEntries(addrs.rounds.map((a: string) => [a, ACCOUNTS[a] ?? null]));
    const report = (await (
      await post("/internal/indexer/verify", { accounts }, ADMIN)
    ).json()) as Json;
    expect(report.drift).toEqual([]);
    expect(report.chain).toEqual({ tickets: 10, settled: 2, void: 1 });

    const status = (await (await get("/indexer/status")).json()) as Json;
    expect(status.cursor).toEqual({ head, backfillBefore: head, backfillDone: true });
    expect(status.counts).toMatchObject({
      pools: 3,
      rounds: 3,
      settled: 2,
      voided: 1,
      tickets: 10,
      claims: 10,
      paid: "25000000",
    });
    expect(status.sources).toEqual({
      backfill: { transactions: TXS.length, lastSlot: expect.any(Number) },
    });

    expect((await post("/internal/indexer/reset", {}, ADMIN)).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM rounds").first("n")).toBe(0);
  });

  it("step answers 503 when the RPC can't be reached, and leaves the cursor alone", async () => {
    // Tests run with RPC_URL = http://rpc.test, which doesn't resolve.
    const res = await post("/internal/indexer/step", {}, ADMIN);
    expect(res.status).toBe(503);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM indexer_cursor").first("n")).toBe(0);
  });
});

describe("read API", () => {
  beforeEach(async () => {
    await applyTransactions(
      env.DB,
      TXS.map((t) => decodeTransaction(t)),
      "backfill",
    );
  });

  it("lists vaults newest first with cursor pagination", async () => {
    const p1 = (await (await get("/vaults?limit=2")).json()) as Json;
    expect(p1.items).toHaveLength(2);
    expect(p1.nextCursor).toBeTypeOf("string");
    const p2 = (await (await get(`/vaults?limit=2&cursor=${p1.nextCursor}`)).json()) as Json;
    expect(p2.items).toHaveLength(1);
    expect(p2.nextCursor).toBeNull();
    const all = [...p1.items, ...p2.items];
    expect(new Set(all.map((v: Json) => v.address)).size).toBe(3);
    const locks = all.map((v: Json) => v.lockTs);
    expect(locks).toEqual([...locks].sort((a, b) => b - a));

    const settled = (await (await get("/vaults?state=settled")).json()) as Json;
    expect(settled.items.map((v: Json) => v.state)).toEqual(["settled", "settled"]);
    expect((await get("/vaults?state=bogus")).status).toBe(400);
    expect((await get("/vaults?cursor=%%%")).status).toBe(400);
    expect((await get("/vaults?limit=500")).status).toBe(400);
  });

  it("returns one vault by address or by id, with prices", async () => {
    const address = Object.keys(ACCOUNTS).find((a) => a.startsWith("21CiKurG")) as string;
    const v = (await (await get(`/vaults/${address}`)).json()) as Json;
    expect(v).toMatchObject({
      roundId: "7",
      state: "settled",
      tickets: 5,
      pot: "45000000",
      resultMask: 28,
    });
    expect(v.prices.start).toHaveLength(2);
    expect(v.prices.end).toHaveLength(2);
    expect(v.pickCounts).toHaveLength(32);

    expect((await get("/vaults/0")).status).toBe(409); // two pools have a round 0
    const sports = (await (await get(`/vaults/0?pool=${SPORTS_POOL}`)).json()) as Json;
    expect(sports.pool).toBe(SPORTS_POOL);
    expect((await get("/vaults/99")).status).toBe(404);
    expect((await get("/vaults/not-a-key!")).status).toBe(400);
  });

  it("lists a player's tickets and summary", async () => {
    const owner = (await env.DB.prepare(
      "SELECT owner FROM tickets GROUP BY owner ORDER BY COUNT(*) DESC LIMIT 1",
    ).first("owner")) as string;
    const n = (await env.DB.prepare("SELECT COUNT(*) n FROM tickets WHERE owner = ?")
      .bind(owner)
      .first("n")) as number;

    const items: Json[] = [];
    let cursor: string | null = null;
    do {
      const page = (await (
        await get(`/players/${owner}/tickets?limit=1${cursor ? `&cursor=${cursor}` : ""}`)
      ).json()) as Json;
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    expect(items).toHaveLength(n);
    expect(items[0]).toMatchObject({ owner, outcome: expect.stringMatching(/won|lost|refunded/) });

    const summary = (await (await get(`/players/${owner}/summary`)).json()) as Json;
    expect(summary.tickets).toBe(n);
    expect(summary.won + summary.lost + summary.refunded + summary.pending).toBe(n);
    expect(BigInt(summary.staked)).toBe(BigInt(n) * 5_000_000n);

    expect((await get("/players/bad!/tickets")).status).toBe(400);
    const nobody = (await (
      await get("/players/11111111111111111111111111111112/summary")
    ).json()) as Json;
    expect(nobody.tickets).toBe(0);
  });
});
