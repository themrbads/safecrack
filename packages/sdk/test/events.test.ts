import { describe, expect, it } from "vitest";
import { Safecrack } from "../src/client.js";
import { AuthError } from "../src/errors.js";
import { apiError, json, mockFetch } from "./helpers.js";

const evt = (id: string) => ({
  id,
  type: "VaultLocked",
  version: 1,
  occurredAt: "2026-12-06T12:00:00.000Z",
  source: "chain",
  data: { pool: "p", roundId: "1" },
});

function setup(_ctl: AbortController, ...replies: Parameters<typeof mockFetch>) {
  const m = mockFetch(...replies);
  const sleeps: number[] = [];
  const sc = new Safecrack({
    apiKey: "k",
    baseUrl: "https://api.test",
    fetch: m.fetch,
    maxRetries: 0,
    // Yield to the event loop like a real sleep, or a loop that never idles starves timers.
    sleep: async (ms) => {
      sleeps.push(ms);
      await new Promise((r) => setTimeout(r, 0));
    },
    random: () => 1,
  });
  return { sc, ...m, sleeps };
}

describe("events.poll", () => {
  it("starts from the current cursor, yields events, sends the ETag and sleeps when idle", async () => {
    const ctl = new AbortController();
    const { sc, calls, sleeps } = setup(
      ctl,
      json({ data: [], next: "100" }, 200, { etag: '"a"' }),
      json({ data: [evt("e1"), evt("e2")], next: "102" }, 200, { etag: '"b"' }),
      () => {
        ctl.abort(); // the third poll is the last one
        return new Response(null, { status: 304, headers: { etag: '"b"' } });
      },
    );
    const got: string[] = [];
    const cursors: string[] = [];
    for await (const e of sc.events.poll({
      signal: ctl.signal,
      intervalMs: 1000,
      onCursor: (c) => cursors.push(c),
      types: ["VaultLocked"],
    })) {
      got.push(e.id);
    }
    expect(got).toEqual(["e1", "e2"]);
    expect(cursors).toEqual(["100", "102"]);
    expect(calls).toHaveLength(3);
    expect(calls[0]?.url).not.toContain("after=");
    expect(calls[0]?.url).toContain("types=VaultLocked");
    expect(calls[1]?.url).toContain("after=100");
    expect(calls[1]?.headers["if-none-match"]).toBe('"a"');
    expect(calls[2]?.url).toContain("after=102");
    expect(calls[2]?.headers["if-none-match"]).toBe('"b"');
    // idle after the empty first page and after the 304; none after the page that had events
    expect(sleeps).toEqual([1000, 1000]);
  });

  it("backs off with jitter after server errors and recovers without losing the cursor", async () => {
    const ctl = new AbortController();
    const { sc, calls, sleeps } = setup(
      ctl,
      apiError(500, "internal"),
      apiError(503, "unavailable"),
      json({ data: [evt("e1")], next: "7" }),
    );
    const got: string[] = [];
    for await (const e of sc.events.poll({ after: "5", signal: ctl.signal, intervalMs: 1000 })) {
      got.push(e.id);
      ctl.abort();
    }
    expect(got).toEqual(["e1"]);
    expect(calls.map((c) => c.url.includes("after=5"))).toEqual([true, true, true]);
    // random() is 1, so the wait is the cap: 1000 * 2^1 then 1000 * 2^2
    expect(sleeps).toEqual([2000, 4000]);
  });

  it("keeps going through a 429", async () => {
    const ctl = new AbortController();
    const { sc, sleeps } = setup(
      ctl,
      apiError(429, "rate_limited"),
      json({ data: [evt("e1")], next: "8" }),
    );
    for await (const _ of sc.events.poll({ after: "5", signal: ctl.signal })) ctl.abort();
    expect(sleeps).toHaveLength(1);
  });

  it("stops with an AuthError when the key is bad", async () => {
    const ctl = new AbortController();
    const { sc } = setup(ctl, apiError(401, "unauthorized"));
    await expect(sc.events.poll({ after: "1", signal: ctl.signal }).next()).rejects.toBeInstanceOf(
      AuthError,
    );
  });

  it("ends quietly when the signal is already aborted", async () => {
    const ctl = new AbortController();
    const { sc, calls } = setup(ctl, json({ data: [], next: "1" }));
    ctl.abort();
    expect((await sc.events.poll({ signal: ctl.signal }).next()).done).toBe(true);
    expect(calls).toHaveLength(0);
  });
});
