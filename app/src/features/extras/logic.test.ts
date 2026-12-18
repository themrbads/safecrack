import { describe, expect, it } from "vitest";
import type { FeedStatus } from "./api";
import { ageText, feedProblem, formatPrice, shortMint } from "./logic";

const feed = (over: Partial<FeedStatus>): FeedStatus => ({
  feed: 0,
  symbol: "SOL/USD",
  verdict: "fresh",
  price: "14832000000",
  confidence: "1",
  expo: -8,
  confidenceBps: 1,
  confidenceTooWide: false,
  publishTime: 1,
  ageSecs: 20,
  checkedAt: 1,
  gapSince: null,
  lastRead: "ok",
  ...over,
});

describe("extras logic", () => {
  it("formats 64-bit prices exactly", () => {
    expect(formatPrice("14832000000", -8)).toBe("148.32");
    expect(formatPrice("9876543210000", -8)).toBe("98,765.43");
    expect(formatPrice("9223372036854775807", -8)).toBe("92,233,720,368.55");
    expect(formatPrice("12345", -8)).toBe("0.0001");
    expect(formatPrice("5", 2)).toBe("500");
    expect(formatPrice(null, null)).toBe("No price yet");
  });
  it("says ages in plain units", () => {
    expect([ageText(null), ageText(20), ageText(125), ageText(7300)]).toEqual(["never", "20 s old", "2 min old", "2 h old"]);
  });
  it("has a sentence for each way a feed can be wrong, and none when fine", () => {
    expect(feedProblem(feed({}))).toBeNull();
    expect(feedProblem(feed({ verdict: "missing" }))).toContain("haven't read");
    expect(feedProblem(feed({ confidenceTooWide: true }))).toContain("too uncertain");
    expect(feedProblem(feed({ verdict: "stale" }))).toContain("may be old");
  });
  it("shortens a mint in the middle", () => {
    expect(shortMint("4yF8dthFGGqmy6rQoPkUdL3C71gpgXjNVveW7tS6Ttns")).toBe("4yF8…Ttns");
  });
});
