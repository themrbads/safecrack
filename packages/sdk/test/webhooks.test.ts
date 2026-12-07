import {
  deriveWebhookSecret,
  signatureHeader,
  verifyWebhookSignature,
} from "@safecrack/shared/webhooks";
import { describe, expect, it } from "vitest";
import { WebhookSignatureError } from "../src/errors.js";
import { signWebhook, verifyWebhook } from "../src/webhooks.js";

const secret = "whsec_test_secret_one";
const body = JSON.stringify({
  id: "sig:0:VaultLocked",
  type: "VaultLocked",
  version: 1,
  occurredAt: "2026-12-06T12:00:00.000Z",
  source: "chain",
  data: { pool: "P".repeat(32), roundId: "7" },
});
const T = 1_800_000_000;

const reason = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(WebhookSignatureError);
    return (e as WebhookSignatureError).reason;
  }
  throw new Error("expected a rejection");
};

describe("verifyWebhook", () => {
  it("accepts a valid signature and returns the parsed event", async () => {
    const header = await signWebhook(body, secret, T);
    const evt = await verifyWebhook(body, header, secret, { now: T + 10 });
    expect(evt.type).toBe("VaultLocked");
    expect(evt.id).toBe("sig:0:VaultLocked");
  });

  it("rejects a tampered body", async () => {
    const header = await signWebhook(body, secret, T);
    expect(
      await reason(verifyWebhook(body.replace('"7"', '"8"'), header, secret, { now: T })),
    ).toBe("mismatch");
  });

  it("rejects the wrong secret", async () => {
    const header = await signWebhook(body, secret, T);
    expect(await reason(verifyWebhook(body, header, "whsec_other", { now: T }))).toBe("mismatch");
  });

  it("rejects an old timestamp (replay) and a far-future one, and honours toleranceSecs", async () => {
    const header = await signWebhook(body, secret, T);
    expect(await reason(verifyWebhook(body, header, secret, { now: T + 301 }))).toBe("stale");
    expect(await reason(verifyWebhook(body, header, secret, { now: T - 301 }))).toBe("stale");
    await expect(
      verifyWebhook(body, header, secret, { now: T + 301, toleranceSecs: 600 }),
    ).resolves.toBeTruthy();
  });

  it("does not let a changed timestamp pass: t is part of the signed text", async () => {
    const header = await signWebhook(body, secret, T);
    const forged = header.replace(`t=${T}`, `t=${T + 100}`);
    expect(await reason(verifyWebhook(body, forged, secret, { now: T + 100 }))).toBe("mismatch");
  });

  it("accepts either secret during a rotation, and a header with two signatures", async () => {
    const oldSecret = "whsec_old";
    const both = await signatureHeader([secret, oldSecret], T, body);
    // a receiver that still holds only the old one, and one that has only the new one
    await expect(verifyWebhook(body, both, oldSecret, { now: T })).resolves.toBeTruthy();
    await expect(verifyWebhook(body, both, secret, { now: T })).resolves.toBeTruthy();
    // a receiver that lists both
    await expect(verifyWebhook(body, both, [secret, oldSecret], { now: T })).resolves.toBeTruthy();
  });

  it("rejects missing, empty and garbled headers", async () => {
    for (const h of [
      undefined,
      null,
      "",
      "garbage",
      "t=abc,v1=zz",
      `t=${T}`,
      `v1=${"a".repeat(64)}`,
    ]) {
      expect(await reason(verifyWebhook(body, h, secret, { now: T }))).toBe("malformed");
    }
  });

  it("rejects a correctly signed body that is not an event", async () => {
    for (const raw of ["not json", JSON.stringify({ hello: 1 }), "null"]) {
      const header = await signWebhook(raw, secret, T);
      expect(await reason(verifyWebhook(raw, header, secret, { now: T }))).toBe("bad_body");
    }
  });

  it("matches the server's implementation byte for byte", async () => {
    const derived = await deriveWebhookSecret("master", "ep_1", 1);
    const serverHeader = await signatureHeader([derived], T, body);
    expect(await signWebhook(body, derived, T)).toBe(serverHeader);
    expect(
      await verifyWebhookSignature(body, await signWebhook(body, derived, T), derived, { now: T }),
    ).toEqual({
      ok: true,
      timestamp: T,
    });
  });
});
