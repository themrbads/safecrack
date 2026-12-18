import { describe, expect, it } from "vitest";
import {
  backoffMs,
  endpointLabel,
  failoverFetch,
  type FetchLike,
  parseRpcUrls,
  RpcError,
  RpcPool,
  RpcUnavailable,
} from "./rpc-failover";

/** A fake network: each URL answers with the status (or throws) that `plan` says. */
function net(plan: Record<string, number | "down" | (() => number)>) {
  const hits: string[] = [];
  const fetchFn: FetchLike = async (url) => {
    hits.push(url);
    const p = plan[url];
    if (p === "down")
      throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const status = typeof p === "function" ? p() : (p ?? 200);
    return { status, json: async () => ({ jsonrpc: "2.0", id: 1, result: "ok" }) };
  };
  return { hits, fetchFn };
}
const A = "https://a.test/?api-key=SECRET-A";
const B = "https://b.test/";
const init = { method: "POST", body: "{}" };

// These five mirror ops/rpc-failover.test.mjs so the two ports give the same answers.
describe("failoverFetch (same behaviour as ops/rpc-failover.mjs)", () => {
  it("uses the first endpoint while it answers", async () => {
    const n = net({ [A]: 200, [B]: 200 });
    const f = failoverFetch([A, B], { fetch: n.fetchFn });
    expect((await f("ignored", init)).status).toBe(200);
    expect(n.hits).toEqual([A]);
  });

  it("moves to the next endpoint on a 429, then stays there for the cooldown", async () => {
    const n = net({ [A]: 429, [B]: 200 });
    let t = 1000;
    const logs: string[] = [];
    const f = failoverFetch([A, B], {
      fetch: n.fetchFn,
      now: () => t,
      cooldownMs: 60_000,
      log: (m) => logs.push(m),
    });
    expect((await f("x", init)).status).toBe(200);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/429/);
    expect((await f("x", init)).status).toBe(200);
    expect(n.hits.filter((h) => h === A)).toHaveLength(1); // not hammered during the cooldown
    t += 61_000;
    await f("x", init);
    expect(n.hits.filter((h) => h === A)).toHaveLength(2); // preferred endpoint again
  });

  it("fails over when an endpoint is down", async () => {
    const n = net({ [A]: "down", [B]: 200 });
    const f = failoverFetch([A, B], { fetch: n.fetchFn });
    expect((await f("x", init)).status).toBe(200);
  });

  it("when every endpoint is limited the caller sees the last 429; when all are down it throws", async () => {
    const n = net({ [A]: 429, [B]: 429 });
    const f = failoverFetch([A, B], { fetch: n.fetchFn });
    expect((await f("x", init)).status).toBe(429);
    expect(n.hits).toHaveLength(2);
    const dead = net({ [A]: "down" });
    await expect(failoverFetch([A], { fetch: dead.fetchFn })("x", init)).rejects.toThrow();
  });

  it("names a malformed endpoint by position and never prints it (it may hold a key)", async () => {
    const n = net({ [A]: 429 });
    const logs: string[] = [];
    const f = failoverFetch([A, "not a url?api-key=SECRET"], {
      fetch: async (url, i) => {
        if (url.startsWith("not a url")) throw new TypeError("Invalid URL");
        return n.fetchFn(url, i);
      },
      log: (m) => logs.push(m),
    });
    expect((await f("x", init)).status).toBe(429);
    expect(logs.some((m) => m.includes("endpoint 2"))).toBe(true);
    expect(logs.every((m) => !m.includes("SECRET"))).toBe(true);
  });
});

describe("RpcPool", () => {
  const reply = (body: unknown, status = 200) => ({ status, json: async () => body });

  it("returns the result and which endpoint answered", async () => {
    const pool = new RpcPool([A, B], { fetch: async () => reply({ result: 42 }) });
    expect(await pool.call("getSlot", [])).toEqual({ value: 42, endpoint: 0 });
  });

  it("fails over on 403, 429, 5xx and a timeout, and keeps the cooldown", async () => {
    for (const bad of [403, 429, 500, 503]) {
      const hits: string[] = [];
      const pool = new RpcPool([A, B], {
        fetch: async (url) => {
          hits.push(url);
          return url === A ? reply({}, bad) : reply({ result: "ok" });
        },
      });
      expect((await pool.call("getSlot", [])).endpoint).toBe(1);
      await pool.call("getSlot", []);
      expect(hits.filter((h) => h === A)).toHaveLength(1);
    }
    const slow = new RpcPool([A, B], {
      timeoutMs: 5,
      fetch: (url, i) =>
        url === A
          ? new Promise((_, rej) => {
              const sig = i?.signal as {
                addEventListener(t: string, f: () => void): void;
                reason: unknown;
              };
              sig.addEventListener("abort", () => rej(sig.reason));
            })
          : Promise.resolve(reply({ result: "ok" })),
    });
    expect((await slow.call("getSlot", [])).endpoint).toBe(1);
  });

  it("a JSON-RPC error is an answer: it throws RpcError and never moves to another endpoint", async () => {
    const hits: string[] = [];
    const pool = new RpcPool([A, B], {
      fetch: async (url) => {
        hits.push(url);
        return reply({
          error: { code: -32002, message: "Transaction simulation failed", data: { logs: [] } },
        });
      },
    });
    await expect(pool.call("sendTransaction", ["x"])).rejects.toBeInstanceOf(RpcError);
    expect(hits).toEqual([A]);
  });

  it("throws RpcUnavailable when every endpoint is down, and counts the failures", async () => {
    const pool = new RpcPool([A, B], { fetch: async () => reply({}, 429) });
    await expect(pool.call("getSlot", [])).rejects.toBeInstanceOf(RpcUnavailable);
    expect(pool.stats().map((s) => s.failures)).toEqual([1, 1]);
    expect(pool.stats().every((s) => s.coolingUntil !== null)).toBe(true);
  });

  it("`only` keeps a send on the endpoint that gave the blockhash", async () => {
    const hits: string[] = [];
    const pool = new RpcPool([A, B], {
      fetch: async (url) => {
        hits.push(url);
        return reply({}, 429);
      },
    });
    await expect(
      pool.call("sendTransaction", ["x"], { prefer: 1, only: true }),
    ).rejects.toBeInstanceOf(RpcUnavailable);
    expect(hits).toEqual([B]);
    // Without `only`, `prefer` goes first and the other is the fallback.
    hits.length = 0;
    const p2 = new RpcPool([A, B], {
      fetch: async (url) => {
        hits.push(url);
        return url === B ? reply({}, 500) : reply({ result: "ok" });
      },
    });
    expect((await p2.call("sendTransaction", ["x"], { prefer: 1 })).endpoint).toBe(0);
    expect(hits).toEqual([B, A]);
  });

  it("stats and logs show hosts only, never an api key", async () => {
    const logs: string[] = [];
    const pool = new RpcPool([A, B], {
      log: (m) => logs.push(m),
      fetch: async (url) => (url === A ? reply({}, 429) : reply({ result: 1 })),
    });
    await pool.call("getSlot", []);
    expect(JSON.stringify(pool.stats())).not.toContain("SECRET");
    expect(logs.join()).not.toContain("SECRET");
    expect(pool.stats()[0]?.host).toBe("a.test");
  });

  it("refuses an empty list", () => {
    expect(() => new RpcPool([])).toThrow(RpcUnavailable);
  });
});

describe("helpers", () => {
  it("backoffMs doubles, jitters by ±25% and caps at 60 s", () => {
    const mid = () => 0.5;
    expect([0, 1, 2, 3].map((a) => backoffMs(a, { random: mid }))).toEqual([
      1000, 2000, 4000, 8000,
    ]);
    expect(backoffMs(20, { random: () => 1 })).toBe(60_000);
    expect(backoffMs(2, { random: () => 0 })).toBe(3000);
    expect(backoffMs(2, { random: () => 1 })).toBe(5000);
  });

  it("parseRpcUrls trims, drops empties and duplicates", () => {
    expect(parseRpcUrls(" https://a , ,https://b,https://a ")).toEqual(["https://a", "https://b"]);
    expect(parseRpcUrls(undefined)).toEqual([]);
  });

  it("endpointLabel is host-only", () => {
    expect(endpointLabel(A, 0)).toBe("a.test");
    expect(endpointLabel("garbage", 3)).toBe("endpoint 4");
  });
});
