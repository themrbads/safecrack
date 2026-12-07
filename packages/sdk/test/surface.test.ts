import { describe, expect, it } from "vitest";
import pkg from "../package.json";
import card from "../src/card.ts?raw";
import client from "../src/client.ts?raw";
import errors from "../src/errors.ts?raw";
import http from "../src/http.ts?raw";
import index from "../src/index.ts?raw";
import types from "../src/types.ts?raw";
import verify from "../src/verify.ts?raw";
import webhooks from "../src/webhooks.ts?raw";
import * as sdk from "../src/index.js";

describe("public surface", () => {
  it("has no `any` in the source (so none in the public types)", () => {
    const files = { card, client, errors, http, index, types, verify, webhooks };
    for (const [name, text] of Object.entries(files)) {
      expect(text, name).not.toMatch(/(:|<|as|,)\s*any\b/);
    }
  });

  it("exports what the README promises", () => {
    for (const name of [
      "Safecrack",
      "verifyWebhook",
      "signWebhook",
      "verifyProof",
      "PredictionCard",
      "ApiError",
      "AuthError",
      "NotFoundError",
      "RateLimitError",
      "NetworkError",
      "WebhookSignatureError",
      "WEBHOOK_EVENT_TYPES",
    ]) {
      expect(sdk, name).toHaveProperty(name);
    }
  });

  it("has no runtime dependencies", () => {
    expect((pkg as { dependencies?: unknown }).dependencies).toBeUndefined();
  });
});
