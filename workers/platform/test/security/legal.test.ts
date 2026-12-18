// Legal acceptance and the public security config (ADR 0036 C): off means 404, on records one
// row per wallet and version, the old version is refused with the current one named.
import { LEGAL_VERSION } from "@safecrack/shared/security";
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { api, errorOf } from "../helpers";
import { player } from "../safety-helpers";
import { callWith } from "./helpers";

const ON = { FEATURE_AGE_GATE: "on" };

describe("GET /api/v1/security/config", () => {
  it("is public, cacheable, and fails closed", async () => {
    const res = await api("/api/v1/security/config");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age=60");
    expect(await res.json()).toEqual({
      ageGate: false,
      playLimits: false,
      legalVersion: LEGAL_VERSION,
    });
    const on = await callWith("/api/v1/security/config", {
      FEATURE_AGE_GATE: "on",
      FEATURE_PLAY_LIMITS: "on",
    });
    expect(await on.json()).toMatchObject({ ageGate: true, playLimits: true });
    const odd = await callWith("/api/v1/security/config", {
      FEATURE_AGE_GATE: "ON",
      FEATURE_PLAY_LIMITS: "true",
    });
    expect(await odd.json()).toMatchObject({ ageGate: false, playLimits: false });
  });
});

describe("legal acceptance", () => {
  it("is 404 'Not available' while the age gate is off, and needs a session when on", async () => {
    const p = await player();
    const off = await api("/api/v1/legal/status", { cookie: p.cookie });
    expect(off.status).toBe(404);
    expect((await errorOf(off)).message).toBe("Not available");
    expect((await callWith("/api/v1/legal/status", ON)).status).toBe(401);
    const post = await api("/api/v1/legal/accept", {
      cookie: p.cookie,
      body: { version: LEGAL_VERSION, over18: true },
    });
    expect(post.status).toBe(404);
  });

  it("records the acceptance once per wallet and version", async () => {
    const p = await player();
    const status = async () =>
      (await (await callWith("/api/v1/legal/status", ON, { cookie: p.cookie })).json()) as {
        accepted: boolean;
        acceptedAt: number | null;
        version: string;
      };
    expect(await status()).toMatchObject({
      accepted: false,
      acceptedAt: null,
      version: LEGAL_VERSION,
    });
    const accept = () =>
      callWith("/api/v1/legal/accept", ON, {
        cookie: p.cookie,
        body: { version: LEGAL_VERSION, over18: true },
      });
    const first = (await (await accept()).json()) as { accepted: boolean; acceptedAt: number };
    expect(first.accepted).toBe(true);
    const again = (await (await accept()).json()) as { acceptedAt: number };
    expect(again.acceptedAt).toBe(first.acceptedAt); // idempotent: the first time stays
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM legal_acceptances WHERE wallet = ?1")
      .bind(p.wallet)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("refuses an old version (409 with the current one), and anything but over18 true", async () => {
    const p = await player();
    const old = await callWith("/api/v1/legal/accept", ON, {
      cookie: p.cookie,
      body: { version: "2020-01-01", over18: true },
    });
    expect(old.status).toBe(409);
    expect(
      ((await old.json()) as { error: { details: { version: string } } }).error.details.version,
    ).toBe(LEGAL_VERSION);
    for (const body of [
      { version: LEGAL_VERSION, over18: false },
      { version: LEGAL_VERSION },
      { over18: true },
    ]) {
      expect((await callWith("/api/v1/legal/accept", ON, { cookie: p.cookie, body })).status).toBe(
        400,
      );
    }
  });
});
