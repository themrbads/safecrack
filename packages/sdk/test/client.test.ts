import { describe, expect, it } from "vitest";
import { Safecrack } from "../src/client.js";
import {
  ApiError,
  AuthError,
  NetworkError,
  NotFoundError,
  RateLimitError,
  SafecrackError,
} from "../src/errors.js";
import { parseRetryAfter } from "../src/http.js";
import { apiError, fastRetry, json, mockFetch } from "./helpers.js";

const BASE = "https://api.test";
function client(fetch: ReturnType<typeof mockFetch>["fetch"], extra = {}) {
  const retry = fastRetry();
  return {
    sc: new Safecrack({ apiKey: "sk_test_abc", baseUrl: `${BASE}/`, fetch, ...retry, ...extra }),
    retry,
  };
}

describe("one mocked-server test per method", () => {
  const cases: [string, (sc: Safecrack) => Promise<unknown>, string, unknown][] = [
    [
      "health",
      (s) => s.health(),
      "/health",
      { ok: true, version: "0.1.0", tier: "sandbox", key: "sk_test_" },
    ],
    [
      "vaults.list",
      (s) => s.vaults.list({ status: "active", limit: 5 }),
      "/vaults?status=active&limit=5",
      { data: [], next: null },
    ],
    ["vaults.get", (s) => s.vaults.get("227"), "/vaults/227", { roundId: "227" }],
    ["vaults.result", (s) => s.vaults.result("227"), "/vaults/227/result", { result: "YNYNY" }],
    ["vaults.crowd", (s) => s.vaults.crowd("227"), "/vaults/227/crowd", { tickets: 3 }],
    ["profiles.get", (s) => s.profiles.get("ada"), "/profiles/ada", { person: { handle: "ada" } }],
    [
      "profiles.stats",
      (s) => s.profiles.stats("ada"),
      "/profiles/ada/stats",
      { stats: null, updatedAt: null },
    ],
    [
      "leaderboards.get",
      (s) => s.leaderboards.get("global", { period: "weekly", metric: "accuracy" }),
      "/leaderboards/global?period=weekly&metric=accuracy",
      { board: "global" },
    ],
    [
      "tournaments.list",
      (s) => s.tournaments.list({ status: "live" }),
      "/tournaments?status=live",
      { data: [], next: null },
    ],
    ["tournaments.get", (s) => s.tournaments.get("t1"), "/tournaments/t1", { id: "t1" }],
    ["rounds.proof", (s) => s.rounds.proof("227"), "/rounds/227/verify", { round: "r" }],
    [
      "events.list",
      (s) => s.events.list({ after: "5", types: ["VaultSettled", "VaultLocked"] }),
      "/events?after=5&types=VaultSettled%2CVaultLocked",
      { data: [], next: "5" },
    ],
  ];
  for (const [name, call, path, body] of cases) {
    it(name, async () => {
      const { fetch, calls } = mockFetch(json(body));
      const { sc } = client(fetch);
      expect(await call(sc)).toEqual(body);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe(`${BASE}/api/v1/public${path}`);
    });
  }

  it("sends the key as a bearer header and never in the URL", async () => {
    const { fetch, calls } = mockFetch(json({ ok: true }));
    await client(fetch).sc.health();
    expect(calls[0]?.headers.authorization).toBe("Bearer sk_test_abc");
    expect(calls[0]?.url).not.toContain("sk_test");
  });

  it("encodes path segments", async () => {
    const { fetch, calls } = mockFetch(json({}));
    await client(fetch).sc.profiles.get("a/b c");
    expect(calls[0]?.url).toContain("/profiles/a%2Fb%20c");
  });

  it("vaults.all walks every page", async () => {
    const { fetch, calls } = mockFetch(
      json({ data: [{ roundId: "1" }], next: "c1" }),
      json({ data: [{ roundId: "2" }], next: "c2" }),
      json({ data: [{ roundId: "3" }], next: null }),
    );
    const ids: unknown[] = [];
    for await (const v of client(fetch).sc.vaults.all({ limit: 1 })) ids.push(v.roundId);
    expect(ids).toEqual(["1", "2", "3"]);
    expect(calls[1]?.url).toContain("cursor=c1");
    expect(calls[2]?.url).toContain("cursor=c2");
  });

  it("rounds.verify fetches the proof and re-computes it", async () => {
    const proof = {
      round: "r",
      pool: "p",
      roundId: "1",
      settleSignature: null,
      legs: [
        { kind: 0, a: 0, b: 0, bps: 0 },
        { kind: 4, a: 0, b: 0, bps: 0 },
        { kind: 4, a: 0, b: 0, bps: 0 },
        { kind: 4, a: 0, b: 0, bps: 0 },
        { kind: 4, a: 0, b: 0, bps: 0 },
      ],
      start: [{ price: "100", expo: -8, conf: "1", publishTs: 10 }],
      end: [{ price: "110", expo: -8, conf: "1", publishTs: 20 }],
      resultMask: 1,
      pickCounts: Array.from({ length: 32 }, (_, i) => (i === 1 ? 2 : 0)),
      pot: "10",
      valve: null,
      paidScore: 5,
      winners: 2,
      share: "5",
    };
    const ok = await client(mockFetch(json(proof)).fetch).sc.rounds.verify("1");
    expect(ok.ok).toBe(true);
    const liar = await client(mockFetch(json({ ...proof, winners: 3 })).fetch).sc.rounds.verify(
      "1",
    );
    expect(liar.ok).toBe(false);
  });
});

describe("datasets.stream", () => {
  it("streams jsonl rows across pages using X-Next-Cursor", async () => {
    const { fetch, calls } = mockFetch(
      new Response('{"a":1}\n{"a":2}\n', { headers: { "x-next-cursor": "p2" } }),
      new Response('{"a":3}\n'),
    );
    const rows: unknown[] = [];
    for await (const r of client(fetch).sc.datasets.stream("crowd", {
      query: { from: "2026-12-01" },
    }))
      rows.push(r);
    expect(rows).toEqual([{ a: 1 }, { a: 2 }, { a: 3 }]);
    expect(calls[0]?.url).toBe(`${BASE}/api/v1/public/datasets/crowd.jsonl?from=2026-12-01`);
    expect(calls[1]?.url).toContain("cursor=p2");
  });

  it("parses csv with quotes and newlines inside fields", async () => {
    const { fetch } = mockFetch(
      new Response('id,note\r\n1,"he said ""hi"",\nthen left"\r\n2,plain\r\n'),
    );
    const rows: unknown[] = [];
    for await (const r of client(fetch).sc.datasets.stream("tickets", { format: "csv" }))
      rows.push(r);
    expect(rows).toEqual([
      ["id", "note"],
      ["1", 'he said "hi",\nthen left'],
      ["2", "plain"],
    ]);
  });
});

describe("errors", () => {
  it("maps statuses to typed errors that carry the API's code and request id", async () => {
    const auth = await client(mockFetch(apiError(401, "unauthorized")).fetch)
      .sc.health()
      .catch((e) => e);
    expect(auth).toBeInstanceOf(AuthError);
    expect(auth).toBeInstanceOf(ApiError);
    expect(auth).toBeInstanceOf(SafecrackError);
    expect(auth).toMatchObject({ status: 401, code: "unauthorized", requestId: "req_1" });
    const scope = await client(mockFetch(apiError(403, "forbidden")).fetch)
      .sc.health()
      .catch((e) => e);
    expect(scope).toBeInstanceOf(AuthError);
    const nf = await client(mockFetch(apiError(404, "not_found")).fetch)
      .sc.profiles.get("x")
      .catch((e) => e);
    expect(nf).toBeInstanceOf(NotFoundError);
    const bad = await client(mockFetch(apiError(400, "bad_request")).fetch)
      .sc.vaults.list()
      .catch((e) => e);
    expect(bad).toMatchObject({ status: 400, code: "bad_request" });
  });

  it("does not retry 4xx other than 429", async () => {
    const { fetch, calls } = mockFetch(apiError(404, "not_found"));
    await client(fetch)
      .sc.vaults.get("1")
      .catch(() => {});
    expect(calls).toHaveLength(1);
  });

  it("copes with an error body that is not JSON", async () => {
    const e = await client(
      mockFetch(new Response("<html>bad gateway</html>", { status: 404 })).fetch,
    )
      .sc.vaults.get("1")
      .catch((x) => x);
    expect(e).toBeInstanceOf(NotFoundError);
    expect(e.message).toBe("HTTP 404");
  });

  it("requires a key and a fetch", () => {
    expect(() => new Safecrack({ apiKey: "" })).toThrow(SafecrackError);
  });
});

describe("retries", () => {
  it("retries a 503 with jitter and then succeeds", async () => {
    const { fetch, calls } = mockFetch(apiError(503, "unavailable"), json({ ok: true }));
    const { sc, retry } = client(fetch);
    await sc.health();
    expect(calls).toHaveLength(2);
    expect(retry.sleeps).toEqual([250]); // full jitter: random() 0.5 * min(8000, 500 * 2^0)
  });

  it("honours Retry-After (seconds) on a 429, with a little extra jitter", async () => {
    const { fetch } = mockFetch(
      apiError(429, "rate_limited", { "retry-after": "3" }),
      json({ ok: true }),
    );
    const { sc, retry } = client(fetch);
    await sc.health();
    expect(retry.sleeps).toHaveLength(1);
    expect(retry.sleeps[0]).toBeGreaterThanOrEqual(3_000);
    expect(retry.sleeps[0]).toBeLessThan(3_250);
  });

  it("gives up after maxRetries and throws the last error", async () => {
    const { fetch, calls } = mockFetch(apiError(500, "internal"));
    const { sc } = client(fetch, { maxRetries: 2 });
    await expect(sc.health()).rejects.toMatchObject({ status: 500 });
    expect(calls).toHaveLength(3);
  });

  it("throws a RateLimitError at once when Retry-After is longer than we will wait", async () => {
    const { fetch, calls } = mockFetch(apiError(429, "rate_limited", { "retry-after": "600" }));
    const e = await client(fetch)
      .sc.health()
      .catch((x) => x);
    expect(e).toBeInstanceOf(RateLimitError);
    expect(e.retryAfterSecs).toBe(600);
    expect(calls).toHaveLength(1);
  });

  it("retries a dropped connection, then reports a NetworkError", async () => {
    const { fetch, calls } = mockFetch(new TypeError("fetch failed"));
    const e = await client(fetch, { maxRetries: 1 })
      .sc.health()
      .catch((x) => x);
    expect(e).toBeInstanceOf(NetworkError);
    expect(calls).toHaveLength(2);
  });

  it("does not retry when the caller aborts", async () => {
    const ctl = new AbortController();
    const { fetch, calls } = mockFetch(() => {
      ctl.abort();
      throw new DOMException("aborted", "AbortError");
    });
    const { sc } = client(fetch);
    await expect(sc.datasets.stream("x", { signal: ctl.signal }).next()).rejects.toBeInstanceOf(
      DOMException,
    );
    expect(calls).toHaveLength(1);
  });

  it("aborts a request that takes longer than timeoutMs", async () => {
    const fetch = (_u: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(new DOMException("t", "AbortError"))),
      );
    const e = await new Safecrack({ apiKey: "k", fetch, timeoutMs: 5, maxRetries: 0 })
      .health()
      .catch((x) => x);
    expect(e).toBeInstanceOf(NetworkError);
  });
});

describe("parseRetryAfter", () => {
  it("reads seconds and HTTP dates, ignores junk", () => {
    expect(parseRetryAfter("12")).toBe(12);
    const now = Date.parse("2026-12-06T12:00:00Z");
    expect(parseRetryAfter("Sun, 06 Dec 2026 12:00:30 GMT", now)).toBe(30);
    expect(parseRetryAfter("Sun, 06 Dec 2026 11:00:00 GMT", now)).toBe(0);
    expect(parseRetryAfter("soon")).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });
});
