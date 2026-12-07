import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as sdk from "../src/index.js";

const src = join(import.meta.dirname, "..", "src");

describe("public surface", () => {
  it("has no `any` in the source (so none in the public types)", () => {
    for (const f of readdirSync(src)) {
      const text = readFileSync(join(src, f), "utf8");
      expect(text, f).not.toMatch(/(:|<|as|,)\s*any\b/);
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
    const pkg = JSON.parse(readFileSync(join(src, "..", "package.json"), "utf8"));
    expect(pkg.dependencies).toBeUndefined();
  });
});
