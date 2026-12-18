// Oracle read side (workstream: solana-extras): parsing, verdicts, the job, the routes.
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { httpRpc } from "../src/indexer/rpc";
import {
  confBps,
  type HealthRow,
  OracleParseError,
  ORACLE_FEEDS,
  PRICE_WINDOW_SECS,
  parsePriceUpdate,
  verdictOf,
} from "../src/oracle/feeds";
import { isOracleTick, oracleJob } from "../src/oracle/job";
import { checkOracles, loadHealth } from "../src/oracle/store";
import { oracleStatus } from "../src/oracle/status";
import { account, b64, ctxSlot, mockRpc, randomSignature } from "./helpers";
import { apiWith, priceAccount } from "./extras-helpers";

const T = 1_800_000_000;
const rpc = () => httpRpc("http://rpc.test", { minIntervalMs: 0 });
const feedAccounts = (a: Uint8Array | null, b: Uint8Array | null) => ({
  getMultipleAccounts: () => ({
    ...ctxSlot,
    value: [a ? account(a) : null, b ? account(b) : null],
  }),
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM oracle_health"),
    env.DB.prepare("DELETE FROM price_snapshots"),
  ]);
});

describe("parsePriceUpdate (same checks as the program)", () => {
  it("reads price, confidence, exponent and publish time", () => {
    const p = parsePriceUpdate(priceAccount(0, { publishTs: T }), ORACLE_FEEDS[0]?.feedId ?? "");
    expect(p).toEqual({ price: 6_189_022_400n, conf: 1_600_183n, expo: -8, publishTs: T });
  });
  it.each([
    ["bad_length", new Uint8Array(50)],
    ["not_fully_verified", priceAccount(0, { level: 0 })],
    ["wrong_feed", priceAccount(1)],
    ["bad_price", priceAccount(0, { price: 0n })],
  ])("refuses %s", (reason, data) => {
    expect(() => parsePriceUpdate(data, ORACLE_FEEDS[0]?.feedId ?? "")).toThrow(
      expect.objectContaining({ reason }),
    );
  });
  it("refuses a wrong discriminator", () => {
    const d = priceAccount(0);
    d[0] = 0;
    expect(() => parsePriceUpdate(d, ORACLE_FEEDS[0]?.feedId ?? "")).toThrow(OracleParseError);
  });
  it("computes confidence in basis points like the program (conf * 10000 / price)", () => {
    expect(confBps(10_000n, 50n)).toBe(50);
    expect(confBps(6_189_022_400n, 1_600_183n)).toBeCloseTo(2.59, 1);
  });
});

describe("checkOracles and verdicts", () => {
  it("stores fresh prices for both feeds in one RPC call", async () => {
    const calls = mockRpc(
      feedAccounts(priceAccount(0, { publishTs: T - 30 }), priceAccount(1, { publishTs: T - 61 })),
    );
    const r = await checkOracles(env.DB, rpc(), T);
    expect(calls).toHaveLength(1);
    expect(r.rpcFailed).toBe(false);
    const status = oracleStatus(await loadHealth(env.DB), T + 10);
    expect(status.feeds.map((f) => f.verdict)).toEqual(["fresh", "fresh"]);
    expect(status.feeds[0]).toMatchObject({ symbol: "SOL/USD", ageSecs: 30, lastRead: "ok" });
    expect(status.overall).toBe("fresh");
  });

  it("calls a price older than the program's window stale", async () => {
    mockRpc(
      feedAccounts(
        priceAccount(0, { publishTs: T - PRICE_WINDOW_SECS - 1 }),
        priceAccount(1, { publishTs: T - 5 }),
      ),
    );
    await checkOracles(env.DB, rpc(), T);
    const status = oracleStatus(await loadHealth(env.DB), T);
    expect(status.feeds.map((f) => f.verdict)).toEqual(["stale", "fresh"]);
    expect(status.overall).toBe("stale");
  });

  it("reports missing when the account does not exist and nothing was ever read", async () => {
    mockRpc(feedAccounts(null, priceAccount(1, { publishTs: T })));
    await checkOracles(env.DB, rpc(), T);
    const status = oracleStatus(await loadHealth(env.DB), T);
    expect(status.feeds.map((f) => f.verdict)).toEqual(["missing", "fresh"]);
    expect(status.overall).toBe("missing");
  });

  it("flags a confidence interval the program would refuse", async () => {
    mockRpc(
      feedAccounts(
        priceAccount(0, { price: 10_000n, conf: 51n, publishTs: T }),
        priceAccount(1, { publishTs: T }),
      ),
    );
    await checkOracles(env.DB, rpc(), T);
    const [sol] = oracleStatus(await loadHealth(env.DB), T).feeds;
    expect(sol).toMatchObject({ confidenceBps: 51, confidenceTooWide: true, verdict: "fresh" });
  });

  it("keeps the last price and marks it stale when the RPC is down", async () => {
    mockRpc(feedAccounts(priceAccount(0, { publishTs: T }), priceAccount(1, { publishTs: T })));
    await checkOracles(env.DB, rpc(), T);
    vi.restoreAllMocks();
    mockRpc({
      getMultipleAccounts: () => {
        throw new Error("rpc down");
      },
    });
    const r = await checkOracles(env.DB, httpRpc("http://rpc.test", { minIntervalMs: 0 }), T + 300);
    expect(r.rpcFailed).toBe(true);
    const status = oracleStatus(await loadHealth(env.DB), T + 300);
    expect(status.feeds[0]).toMatchObject({
      verdict: "stale",
      price: "6189022400",
      lastRead: "error",
      gapSince: T + 300,
    });
    // the gap start survives the next failed attempt
    await checkOracles(env.DB, httpRpc("http://rpc.test", { minIntervalMs: 0 }), T + 600);
    expect(oracleStatus(await loadHealth(env.DB), T + 600).feeds[0]?.gapSince).toBe(T + 300);
  });

  it("a feed account in the wrong shape never becomes a price", async () => {
    mockRpc(feedAccounts(priceAccount(0, { level: 0 }), priceAccount(1, { publishTs: T })));
    await checkOracles(env.DB, rpc(), T);
    expect(oracleStatus(await loadHealth(env.DB), T).feeds[0]?.verdict).toBe("missing");
  });

  it("shows a healthy-looking row as stale once the job itself stopped", () => {
    const row: HealthRow = {
      feed: 0,
      symbol: "SOL/USD",
      price: "1",
      conf: "0",
      expo: -8,
      publish_ts: T,
      slot: 1,
      read_state: "ok",
      checked_at: T,
      last_ok_at: T,
      gap_since: null,
    };
    expect(verdictOf(row, T + 60)).toBe("fresh");
    expect(verdictOf(row, T + 16 * 60)).toBe("stale");
    expect(verdictOf(null, T)).toBe("missing");
  });
});

describe("oracleJob", () => {
  it("runs only on minute % 5 === 2", () => {
    expect([0, 1, 2, 3, 4, 7].map((m) => isOracleTick(Date.UTC(2026, 11, 6, 12, m)))).toEqual([
      false,
      false,
      true,
      false,
      false,
      true,
    ]);
  });

  it("does nothing, and makes no RPC call, with the flag off", async () => {
    const calls = mockRpc({});
    await oracleJob.run(
      { ...env, FEATURE_ORACLE_PANEL: "off" },
      {} as ExecutionContext,
      Date.UTC(2026, 11, 6, 12, 2),
    );
    expect(calls).toHaveLength(0);
    expect(await loadHealth(env.DB)).toEqual([]);
  });

  it("writes two rows (one per feed) when on", async () => {
    mockRpc(feedAccounts(priceAccount(0, { publishTs: 100 }), priceAccount(1, { publishTs: 100 })));
    await oracleJob.run(
      { ...env, FEATURE_ORACLE_PANEL: "on" },
      {} as ExecutionContext,
      Date.UTC(2026, 11, 6, 12, 2),
    );
    expect(await loadHealth(env.DB)).toHaveLength(2);
  });
});

describe("oracle routes", () => {
  it("answer 404 with the flag off", async () => {
    for (const p of ["/api/v1/oracle/status", "/api/v1/oracle/history"]) {
      expect((await apiWith(p, { FEATURE_ORACLE_PANEL: "off" })).status).toBe(404);
    }
    expect(
      (await apiWith("/api/v1/oracle/status", { FEATURE_ORACLE_PANEL: undefined })).status,
    ).toBe(404);
  });

  it("serve /status with both feeds, cached 15 s", async () => {
    mockRpc(
      feedAccounts(
        priceAccount(0, { publishTs: Math.floor(Date.now() / 1000) }),
        priceAccount(1, { publishTs: Math.floor(Date.now() / 1000) }),
      ),
    );
    await checkOracles(env.DB, rpc(), Math.floor(Date.now() / 1000));
    const res = await apiWith("/api/v1/oracle/status", { FEATURE_ORACLE_PANEL: "on" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age=15");
    const body = (await res.json()) as {
      feeds: { verdict: string }[];
      overall: string;
      windowSecs: number;
    };
    expect(body.windowSecs).toBe(PRICE_WINDOW_SECS);
    expect(body.feeds.map((f) => f.verdict)).toEqual(["fresh", "fresh"]);
  });

  it("serve /status as missing before the first check", async () => {
    const res = await apiWith("/api/v1/oracle/status", { FEATURE_ORACLE_PANEL: "on" });
    expect(((await res.json()) as { overall: string }).overall).toBe("missing");
  });

  it("serve /history from price_snapshots, one feed, newest first, bounded", async () => {
    const now = Math.floor(Date.now() / 1000);
    const sig = randomSignature();
    for (const [i, ts] of [now - 300, now - 200, now - 100].entries()) {
      await env.DB.prepare(
        "INSERT INTO price_snapshots (round, phase, feed, price, expo, publish_ts, signature) VALUES (?, ?, ?, ?, -8, ?, ?)",
      )
        .bind(`r${i}`, i % 2, 0, String(100 + i), ts, sig)
        .run();
    }
    await env.DB.prepare(
      "INSERT INTO price_snapshots (round, phase, feed, price, expo, publish_ts) VALUES ('rb', 0, 1, '5', -8, ?)",
    )
      .bind(now - 50)
      .run();
    const res = await apiWith("/api/v1/oracle/history?feed=0&limit=2", {
      FEATURE_ORACLE_PANEL: "on",
    });
    const body = (await res.json()) as {
      points: { round: string; phase: string }[];
      symbol: string;
    };
    expect(body.symbol).toBe("SOL/USD");
    expect(body.points.map((p) => p.round)).toEqual(["r2", "r1"]);
    expect(body.points[0]?.phase).toBe("start");
    expect(
      (await apiWith("/api/v1/oracle/history?feed=9", { FEATURE_ORACLE_PANEL: "on" })).status,
    ).toBe(400);
    expect(
      (await apiWith("/api/v1/oracle/history?limit=5000", { FEATURE_ORACLE_PANEL: "on" })).status,
    ).toBe(400);
  });
});
void b64;
