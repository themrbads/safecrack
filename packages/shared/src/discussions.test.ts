import { describe, expect, it } from "vitest";
import {
  checkBody,
  checkLink,
  cleanBody,
  parseScope,
  scopeSchema,
  TREND_GRAVITY,
  tokenize,
  trendScore,
  ulidFloor,
  ulidTime,
} from "./discussions";

describe("links", () => {
  it.each([
    ["https://example.com/a", true],
    ["http://example.com", false],
    ["javascript:alert(1)", false],
    ["data:text/html,<b>x</b>", false],
    ["https://user:pw@example.com", false],
    ["https://localhost/x", false],
  ])("checkLink(%s) ok=%s", (url, ok) => {
    expect(checkLink(url).ok).toBe(ok);
  });

  it("holds shorteners and listed domains, including subdomains", () => {
    expect(checkLink("https://bit.ly/abc").hold).toBe(true);
    expect(checkLink("https://x.grabify.link/abc").hold).toBe(true);
    expect(checkLink("https://solana.com/docs").hold).toBe(false);
  });

  it("refuses bad schemes and a third link in a body", () => {
    expect(checkBody("see javascript:alert(1)").ok).toBe(false);
    expect(checkBody("see data:text/html;base64,AAAA").ok).toBe(false);
    expect(checkBody("plain data: fine").ok).toBe(true);
    expect(checkBody("https://a.com https://b.com").ok).toBe(true);
    const three = checkBody("https://a.com https://b.com https://c.com");
    expect(three.ok).toBe(false);
    expect(three.message).toMatch(/At most 2 links/);
  });

  it("tokenizes links and mentions and leaves everything else as text", () => {
    const t = tokenize("gm @Alice_1 look https://example.com/vault/42, <b>x</b> mail@x.com");
    expect(t).toEqual([
      { t: "text", text: "gm " },
      { t: "mention", handle: "alice_1" },
      { t: "text", text: " look " },
      { t: "link", href: "https://example.com/vault/42", label: "example.com/vault/42" },
      { t: "text", text: ", <b>x</b> mail@x.com" },
    ]);
  });

  it("caps mentions at 5", () => {
    expect(checkBody("@aaa @bbb @ccc @ddd @eee").ok).toBe(true);
    expect(checkBody("@aaa @bbb @ccc @ddd @eee @fff").ok).toBe(false);
  });

  it("cleans control and direction characters", () => {
    expect(cleanBody("  hi‮ there\u0007\n\n\n\nok ")).toBe("hi there\n\nok");
    // Invisible joiners and byte-order marks can't hide a duplicate or a link.
    expect(cleanBody("a\u2060b\ufeffc\u00add")).toBe("abcd");
  });
});

describe("scopes and ids", () => {
  it("accepts public and community scopes only", () => {
    expect(scopeSchema.safeParse("public").success).toBe(true);
    expect(scopeSchema.safeParse("community:sol-maxis").success).toBe(true);
    expect(scopeSchema.safeParse("dm:abc").success).toBe(false);
    expect(parseScope("community:x")).toEqual({ kind: "community", id: "x" });
  });

  it("ulidFloor orders like ULIDs and round-trips the time", () => {
    const t = 1_765_000_000_000;
    expect(ulidTime(ulidFloor(t))).toBe(t);
    expect(ulidFloor(t) < ulidFloor(t + 1)).toBe(true);
    expect(ulidFloor(t)).toHaveLength(26);
  });
});

describe("trendScore", () => {
  // Table test of the formula: (weighted reactions + 2 x repliers + 3 x reposters) / (age + 2)^g
  it.each([
    { reactions: [], repliers: 0, reposters: 0, ageHours: 1, want: 0 },
    { reactions: ["like", "like"], repliers: 0, reposters: 0, ageHours: 0, want: 2 / 2 ** 1.5 },
    { reactions: ["fire"], repliers: 1, reposters: 1, ageHours: 2, want: 6.5 / 4 ** 1.5 },
    { reactions: ["like"], repliers: 2, reposters: 0, ageHours: 7, want: 5 / 27 },
  ] as const)("$reactions $repliers $reposters @$ageHours h", (row) => {
    expect(trendScore({ ...row, reactions: [...row.reactions] })).toBeCloseTo(row.want, 10);
  });

  it("decays: the same engagement scores lower when older; popular decays slower", () => {
    const base = { reactions: ["like" as const], repliers: 1, reposters: 0 };
    expect(trendScore({ ...base, ageHours: 1 })).toBeGreaterThan(
      trendScore({ ...base, ageHours: 10 }),
    );
    const ratio = (g: number) =>
      trendScore({ ...base, ageHours: 48 }, g) / trendScore({ ...base, ageHours: 1 }, g);
    expect(ratio(TREND_GRAVITY.popular)).toBeGreaterThan(ratio(TREND_GRAVITY.trending));
  });
});
