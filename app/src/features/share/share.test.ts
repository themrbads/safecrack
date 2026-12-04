import { beforeEach, describe, expect, it } from "vitest";
import { rememberCode, storedCode } from "./referral";
import { channels } from "./useShare";

describe("share channels", () => {
  it("offer the phone's share sheet only where the browser has one", () => {
    expect(channels({} as Navigator)).toEqual(["x", "telegram", "discord", "copy"]);
    expect(channels({ share: () => Promise.resolve() } as unknown as Navigator)[0]).toBe("native");
  });
});

describe("stored invite code", () => {
  beforeEach(() => localStorage.clear());

  it("keeps the first code for 30 days and refuses junk", () => {
    const t = 1_800_000_000_000;
    expect(rememberCode("<script>", t)).toBeNull();
    expect(storedCode(t)).toBeNull();
    expect(rememberCode("abcd2345", t)).toBe("ABCD2345");
    rememberCode("ZZZZ2345", t + 1000);
    expect(storedCode(t + 1000)).toBe("ABCD2345");
    expect(storedCode(t + 31 * 86_400_000)).toBeNull();
    rememberCode("ZZZZ2345", t + 31 * 86_400_000);
    expect(storedCode(t + 31 * 86_400_000)).toBe("ZZZZ2345");
  });
});
