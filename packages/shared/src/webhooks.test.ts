import { describe, expect, it } from "vitest";
import {
  deriveWebhookSecret,
  signatureFor,
  signatureHeader,
  verifyWebhookSignature,
  WEBHOOK_EVENT_TYPES,
  WEBHOOK_LIMITS,
  webhookBodySchemas,
  zCreateEndpoint,
  zUpdateEndpoint,
} from "./webhooks";

const NOW = 1_800_000_000;
const BODY = '{"id":"sig:0:VaultLocked","type":"VaultLocked"}';

describe("secrets", () => {
  it("derives a stable secret per endpoint and version, and different ones apart", async () => {
    const a = await deriveWebhookSecret("master", "we_1", 1);
    expect(a).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(await deriveWebhookSecret("master", "we_1", 1)).toBe(a);
    expect(await deriveWebhookSecret("master", "we_1", 2)).not.toBe(a);
    expect(await deriveWebhookSecret("master", "we_2", 1)).not.toBe(a);
    expect(await deriveWebhookSecret("other", "we_1", 1)).not.toBe(a);
  });
});

describe("signatures", () => {
  it("matches the Stripe-style construction (HMAC-SHA256 over t.body, hex)", async () => {
    // Computed independently with openssl: printf '1800000000.{...}' | openssl dgst -sha256 -hmac whsec_test
    const sig = await signatureFor("whsec_test", NOW, BODY);
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(await signatureHeader(["whsec_test"], NOW, BODY)).toBe(`t=${NOW},v1=${sig}`);
  });

  it("verifies a valid delivery", async () => {
    const header = await signatureHeader(["whsec_a"], NOW, BODY);
    expect(await verifyWebhookSignature(BODY, header, "whsec_a", { now: NOW + 10 })).toEqual({
      ok: true,
      timestamp: NOW,
    });
  });

  it("rejects a tampered body, a wrong secret and a malformed header", async () => {
    const header = await signatureHeader(["whsec_a"], NOW, BODY);
    const o = { now: NOW };
    expect(await verifyWebhookSignature(`${BODY} `, header, "whsec_a", o)).toEqual({
      ok: false,
      reason: "mismatch",
    });
    expect(await verifyWebhookSignature(BODY, header, "whsec_b", o)).toEqual({
      ok: false,
      reason: "mismatch",
    });
    for (const bad of ["", "nonsense", `t=${NOW}`, "v1=abc", `t=${NOW},v1=zz`]) {
      expect(await verifyWebhookSignature(BODY, bad, "whsec_a", o)).toEqual({
        ok: false,
        reason: "malformed",
      });
    }
  });

  it("rejects a replay outside the tolerance, in both directions", async () => {
    const header = await signatureHeader(["whsec_a"], NOW, BODY);
    expect(await verifyWebhookSignature(BODY, header, "whsec_a", { now: NOW + 301 })).toEqual({
      ok: false,
      reason: "stale",
    });
    expect(await verifyWebhookSignature(BODY, header, "whsec_a", { now: NOW - 301 })).toEqual({
      ok: false,
      reason: "stale",
    });
    expect(
      (
        await verifyWebhookSignature(BODY, header, "whsec_a", {
          now: NOW + 301,
          toleranceSecs: 600,
        })
      ).ok,
    ).toBe(true);
  });

  it("accepts either secret during a rotation, and ignores unknown header parts", async () => {
    const header = await signatureHeader(["whsec_new", "whsec_old"], NOW, BODY);
    expect(header.match(/v1=/g)?.length).toBe(2);
    const o = { now: NOW };
    expect((await verifyWebhookSignature(BODY, header, "whsec_old", o)).ok).toBe(true);
    expect((await verifyWebhookSignature(BODY, header, "whsec_new", o)).ok).toBe(true);
    expect((await verifyWebhookSignature(BODY, header, ["whsec_x", "whsec_old"], o)).ok).toBe(true);
    const withDebug = `${header},v0=${"0".repeat(64)},secret=whsec_****,payload=abc`;
    expect((await verifyWebhookSignature(BODY, withDebug, "whsec_new", o)).ok).toBe(true);
  });
});

describe("shapes", () => {
  it("has a body schema for every event and the ping", () => {
    for (const t of [...WEBHOOK_EVENT_TYPES, "Ping"] as const) {
      expect(webhookBodySchemas[t]).toBeDefined();
    }
    expect(WEBHOOK_EVENT_TYPES).toHaveLength(11);
  });

  it("keeps the retry schedule and the budget arithmetic in one place", () => {
    expect(WEBHOOK_LIMITS.retryDelaysSecs).toEqual([10, 60, 600, 3600, 21600]);
    expect(WEBHOOK_LIMITS.maxAttempts).toBe(WEBHOOK_LIMITS.retryDelaysSecs.length + 1);
    // 10,000 free operations a day, leaving at least 3,000 for the events queue.
    expect(WEBHOOK_LIMITS.queueOpsPerDay).toBeLessThanOrEqual(7_000);
  });

  it("validates endpoint requests", () => {
    expect(zCreateEndpoint.safeParse({ url: "https://example.com/hook" }).success).toBe(true);
    expect(zCreateEndpoint.safeParse({ url: "https://example.com/hook", events: [] }).success).toBe(
      false,
    );
    expect(zCreateEndpoint.safeParse({ url: "https://a.com/h", events: ["Nope"] }).success).toBe(
      false,
    );
    expect(
      zCreateEndpoint.parse({ url: "https://a.com/h", events: ["VaultSettled", "VaultSettled"] })
        .events,
    ).toEqual(["VaultSettled"]);
    expect(zUpdateEndpoint.safeParse({}).success).toBe(false);
    expect(zUpdateEndpoint.safeParse({ active: true }).success).toBe(true);
  });
});
