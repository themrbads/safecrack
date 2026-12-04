import { describe, expect, it } from "vitest";
import {
  cardName,
  cleanText,
  displayNameProblem,
  handleKey,
  handleProblem,
  normalizeHandle,
  type ProfileCard,
  profileUpdateSchema,
} from "./profiles";

describe("handle rules", () => {
  it("accepts ordinary names", () => {
    for (const h of ["heris", "vault_cracker", "sol2moon", "abc"])
      expect(handleProblem(h)).toBeNull();
  });
  it("normalizes case and spaces before checking", () => {
    expect(normalizeHandle("  Heris ")).toBe("heris");
  });
  it("rejects bad shapes", () => {
    expect(handleProblem("ab")).toBe("too_short");
    expect(handleProblem("a".repeat(21))).toBe("too_long");
    expect(handleProblem("héllo")).toBe("characters");
    expect(handleProblem("bad name")).toBe("characters");
    expect(handleProblem("_lead")).toBe("underscores");
    expect(handleProblem("two__in")).toBe("underscores");
    expect(handleProblem("12345")).toBe("no_letter");
  });
  it("blocks reserved names, official-looking names and wallet-like strings", () => {
    expect(handleProblem("admin")).toBe("reserved");
    expect(handleProblem("me")).toBe("too_short");
    expect(handleProblem("settings")).toBe("reserved");
    expect(handleProblem("safecrack")).toBe("reserved");
    expect(handleProblem("safecrack_team")).toBe("looks_official");
    expect(handleProblem("the_official1")).toBe("looks_official");
    expect(handleProblem("phantomwallet")).toBe("looks_official");
    expect(handleProblem("4wfxwp5brkrcrd7m")).toBe("looks_like_wallet");
    expect(handleProblem("supercalifragilis")).toBeNull(); // long but no digits: a word
  });
});

describe("profile update body", () => {
  it("is strict and bounded", () => {
    expect(profileUpdateSchema.safeParse({ bio: "x".repeat(161) }).success).toBe(false);
    expect(profileUpdateSchema.safeParse({ wallet: "x" }).success).toBe(false);
    expect(profileUpdateSchema.safeParse({ avatar: "ring-99" }).success).toBe(false);
    expect(profileUpdateSchema.safeParse({ avatar: "ring-11", bio: null }).success).toBe(true);
  });
  it("strips control and direction characters from text", () => {
    expect(cleanText(" hi\u0000‮there\n ")).toBe("hithere");
  });
});

describe("look-alikes", () => {
  it("reads digits and separators the way a person would", () => {
    expect(handleKey("Safe_Crack")).toBe("safecrack");
    expect(handleKey("S4FE CR4CK")).toBe("safecrack");
    expect(handleKey("adm1n")).toBe("admin");
    expect(handleKey("h3r1s")).toBe("heris");
  });
  it("catches reserved and official names behind look-alikes", () => {
    expect(handleProblem("safe_crack")).toBe("reserved");
    expect(handleProblem("s4fecrack_fan")).toBe("looks_official");
    expect(handleProblem("adm1n")).toBe("reserved");
    expect(handleProblem("supp0rt")).toBe("reserved");
  });
  it("checks display names too", () => {
    expect(displayNameProblem("Ana B")).toBeNull();
    expect(displayNameProblem("Safecrack Support")).toBe("looks_official");
    expect(displayNameProblem("ADMIN")).toBe("reserved");
    expect(displayNameProblem("@heris")).toBe("at_sign");
    expect(displayNameProblem(cleanText("\u00ad\u2060\u2066\ufeff"))).toBe("empty");
  });
  it("strips invisible characters", () => {
    expect(cleanText("a\u00adb\u2060c\u2067d\ufeffe")).toBe("abcde");
  });
});

describe("profile card name", () => {
  const card = (c: Partial<ProfileCard>): ProfileCard => ({
    wallet: null,
    handle: null,
    displayName: null,
    avatar: "ring-0",
    walletHidden: false,
    private: false,
    hideFromBoards: false,
    href: null,
    ...c,
  });
  it("prefers the display name, then @handle, then a short wallet", () => {
    expect(cardName(card({ displayName: "Ana", handle: "ana" }))).toBe("Ana");
    expect(cardName(card({ handle: "ana" }))).toBe("@ana");
    expect(cardName(card({ wallet: "8vAsEStQmbaaNGyZipGjbhvbfYjarX9ZjK81ruUYtWTh" }))).toBe(
      "8vAs…tWTh",
    );
    expect(cardName(card({ walletHidden: true }))).toBe("Hidden player");
  });
});
