import { describe, expect, it } from "vitest";
import { safePath } from "./InboxPage";
import { badge } from "./NotificationBell";
import { ago, fromTime, KIND_LABELS, toTime } from "./labels";

describe("small helpers", () => {
  it("caps the badge at 99+", () => {
    expect(badge(3)).toBe("3");
    expect(badge(99)).toBe("99");
    expect(badge(100)).toBe("99+");
  });
  it("only follows paths inside the app", () => {
    expect(safePath("/vault/12")).toBe("/vault/12");
    expect(safePath("//evil.example")).toBe("/");
    expect(safePath("https://evil.example")).toBe("/");
    expect(safePath("javascript:alert(1)")).toBe("/");
  });
  it("says how long ago", () => {
    const now = 1_700_000_000_000;
    const at = (secsAgo: number) => now / 1000 - secsAgo;
    expect(ago(at(5), now)).toBe("just now");
    expect(ago(at(300), now)).toBe("5 min ago");
    expect(ago(at(7200), now)).toBe("2 h ago");
    expect(ago(at(3 * 86400), now)).toBe("3 d ago");
  });
  it("converts quiet hours to and from time inputs", () => {
    expect(toTime(22 * 60 + 5)).toBe("22:05");
    expect(fromTime("08:30")).toBe(510);
    expect(fromTime(toTime(1439))).toBe(1439);
  });
  it("has a plain label for every kind the shared list names", async () => {
    const { NOTIFY_KINDS } = await import("@safecrack/shared");
    for (const k of NOTIFY_KINDS) expect(KIND_LABELS[k], k).toBeTruthy();
  });
});
