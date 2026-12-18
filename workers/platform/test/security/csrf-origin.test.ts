// CSRF on top of SameSite=Lax: cross-site writes are refused, same-origin and non-browser writes
// pass, the cookie-free game endpoints and webhooks stay open.
import { describe, expect, it } from "vitest";
import { api, errorOf } from "../helpers";
import { player } from "../safety-helpers";

describe("write origin check", () => {
  it("refuses a cross-site write that carries the session cookie", async () => {
    const p = await player();
    for (const headers of <Record<string, string>[]>[
      { origin: "https://evil.example" },
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site", origin: "https://safecrack.test" },
      { origin: "null" },
    ]) {
      const res = await api("/api/v1/safety/guidelines", {
        cookie: p.cookie,
        headers,
        body: { version: 1 },
      });
      expect(res.status, JSON.stringify(headers)).toBe(403);
      expect((await errorOf(res)).message).toBe("Cross-site request refused");
    }
  });

  it("lets same-origin writes and header-less (non-browser) writes reach the handler", async () => {
    const p = await player();
    for (const headers of <Record<string, string>[]>[
      { origin: "https://safecrack.test", "sec-fetch-site": "same-origin" },
      { "sec-fetch-site": "none" },
      {},
    ]) {
      const res = await api("/api/v1/safety/guidelines", {
        cookie: p.cookie,
        headers,
        body: { version: 999 },
      });
      expect(res.status, JSON.stringify(headers)).toBe(409); // handler ran (stale version)
    }
  });

  it("never blocks reads, and leaves the open cookie-free endpoints alone", async () => {
    expect(
      (await api("/api/v1/health", { headers: { origin: "https://other.example" } })).status,
    ).toBe(200);
    const game = await api("/api/v1/game/prepare", {
      headers: { origin: "https://themrbads.github.io", "sec-fetch-site": "cross-site" },
      body: { owner: "nope" },
    });
    expect(game.status).toBe(400); // validation, not the origin check
    const hook = await api("/api/v1/internal/helius", {
      headers: { "sec-fetch-site": "cross-site" },
      body: [],
    });
    expect(hook.status).toBe(401); // bad secret, not the origin check
  });
});
