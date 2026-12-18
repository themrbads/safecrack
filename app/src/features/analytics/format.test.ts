import { describe, expect, it } from "vitest";
import { agoText, dayLabel, retained, share } from "./format";

describe("dashboard formatting", () => {
  it("writes shares and dashes", () => {
    expect(share(0.426)).toBe("43%");
    expect(share(null)).toBe("–");
    expect(retained({ retained: 5, base: 12 })).toBe("42% (5 of 12)");
    expect(retained({ retained: 0, base: 0 })).toBe("–");
  });
  it("labels days and the merged cohort", () => {
    expect(dayLabel("2026-12-01")).toBe("1 Dec");
    expect(dayLabel("other")).toBe("Other weeks");
    expect(dayLabel("junk")).toBe("junk");
  });
  it("says how fresh the numbers are", () => {
    const now = 1_800_000_000_000;
    expect(agoText(null, now)).toBe("Not updated yet");
    expect(agoText(now / 1000 - 30, now)).toBe("Updated just now");
    expect(agoText(now / 1000 - 600, now)).toBe("Updated 10 min ago");
    expect(agoText(now / 1000 - 3 * 3600, now)).toBe("Updated 3 h ago");
    expect(agoText(now / 1000 - 3 * 86400, now)).toBe("Updated 3 d ago");
  });
});
