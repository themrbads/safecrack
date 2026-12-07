import { describe, expect, it } from "vitest";
import { formatApiKey, parseApiKey, TIER_LIMITS } from "./public-api";

describe("api keys", () => {
  it("builds the same body as standard base64url and checks its own checksum", () => {
    const bytes = new Uint8Array(32).map((_, i) => (i * 37 + 11) & 255);
    const key = formatApiKey("live", bytes);
    const want = Buffer.from(bytes).toString("base64url");
    expect(key.slice(8, 8 + 43)).toBe(want);
    expect(key).toHaveLength(8 + 43 + 6);
    expect(parseApiKey(key)).toEqual({ kind: "live", display: `sk_live_${want.slice(0, 8)}` });
    expect(parseApiKey(formatApiKey("test", bytes))?.kind).toBe("test");
  });

  it("rejects a changed character, a short key and another prefix", () => {
    const key = formatApiKey("live", new Uint8Array(32).fill(7));
    const flipped = `${key.slice(0, 20)}${key[20] === "A" ? "B" : "A"}${key.slice(21)}`;
    expect(parseApiKey(flipped)).toBeNull();
    expect(parseApiKey(key.slice(0, -1))).toBeNull();
    expect(parseApiKey(key.replace("sk_live_", "sk_prod_"))).toBeNull();
  });

  it("tiers grow with trust", () => {
    expect(TIER_LIMITS.sandbox.perDay).toBeLessThan(TIER_LIMITS.free.perDay);
    expect(TIER_LIMITS.free.perMinute).toBeLessThan(TIER_LIMITS.partner.perMinute);
  });
});
