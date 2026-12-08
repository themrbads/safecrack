import { describe, expect, it } from "vitest";
import {
  accentProblem,
  cleanPartnerText,
  contrastRatio,
  FALLBACK_ACCENT,
  maskDay,
  partnerSlugKey,
  partnerSlugProblem,
  resolveAccent,
  rewardEventId,
  safeHttpsUrl,
  sniffLogo,
  zApplyPartner,
} from "./partners";

const png = () =>
  Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(16).fill(0)]);
const webp = () =>
  Uint8Array.from([
    ...Buffer.from("RIFF"),
    0,
    0,
    0,
    0,
    ...Buffer.from("WEBP"),
    ...new Array(8).fill(0),
  ]);

describe("slugs", () => {
  it("refuses reserved words, staff words and look-alikes of them", () => {
    expect(partnerSlugProblem("admin")).toBe("reserved");
    expect(partnerSlugProblem("apply")).toBe("reserved");
    expect(partnerSlugProblem("safecrack-labs")).toBe("protected");
    expect(partnerSlugProblem("s4fecrack")).toBe("protected");
    expect(partnerSlugProblem("official-jupiter")).toBe("protected");
    expect(partnerSlugProblem("Jupiter")).toBe("chars");
    expect(partnerSlugProblem("ab")).toBe("length");
    expect(partnerSlugProblem("-jup")).toBe("chars");
    expect(partnerSlugProblem("jupiter")).toBeNull();
  });
  it("gives look-alikes the same key", () => {
    expect(partnerSlugKey("jup1ter")).toBe(partnerSlugKey("jupiter"));
    expect(partnerSlugKey("rnagic")).toBe(partnerSlugKey("magic"));
  });
});

describe("text and links", () => {
  it("strips markup, control and bidi characters", () => {
    expect(cleanPartnerText("  <script>alert(1)</script>Hi‮ there\u0000 ")).toBe(
      "scriptalert(1)/scriptHi there",
    );
  });
  it("takes https links only", () => {
    expect(safeHttpsUrl("https://jup.ag/x")).toBe("https://jup.ag/x");
    for (const bad of [
      "http://jup.ag",
      "javascript:alert(1)",
      "https://user:pw@jup.ag",
      "https://localhost/x",
      "https://127.0.0.1/",
      "https://jup.ag:8443/",
      "data:text/html,hi",
      "not a url",
    ]) {
      expect(safeHttpsUrl(bad), bad).toBeNull();
    }
  });
  it("a hostile apply body is cleaned, not trusted", () => {
    const r = zApplyPartner.parse({
      name: "Jup <b>Labs</b>",
      slug: " JUPITER ",
      kind: "defi",
      brand: { tagline: "<img src=x onerror=1>", links: ["https://jup.ag"] },
    });
    expect(r.name).toBe("Jup bLabs/b");
    expect(r.slug).toBe("jupiter");
    expect(r.brand.tagline).not.toMatch(/[<>]/);
    expect(
      zApplyPartner.safeParse({
        name: "Jup",
        slug: "jup",
        kind: "defi",
        brand: { links: ["javascript:1"] },
      }).success,
    ).toBe(false);
  });
});

describe("accent contrast", () => {
  it("computes WCAG ratios", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(contrastRatio("#777777", "#ffffff")).toBeGreaterThan(4.4);
  });
  it("accepts a mid-tone and refuses colours that vanish on a theme", () => {
    expect(accentProblem("#3b82f6")).toBeNull();
    expect(accentProblem("#ffff99")).toMatch(/light/);
    expect(accentProblem("#0a0a14")).toMatch(/dark/);
    expect(accentProblem("blue")).toMatch(/hex/);
  });
  it("falls back for a bad accent and flags it", () => {
    expect(resolveAccent("#ffff99")).toMatchObject({ accent: FALLBACK_ACCENT, fellBack: true });
    expect(resolveAccent(null)).toMatchObject({ accent: FALLBACK_ACCENT, fellBack: false });
    const ok = resolveAccent("#3B82F6");
    expect(ok).toMatchObject({ accent: "#3b82f6", fellBack: false });
    // Text on the accent always reads at 4.5:1 or better.
    expect(contrastRatio(ok.accent, ok.onAccent)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("logo sniffing", () => {
  it("knows PNG and WebP by their bytes", () => {
    expect(sniffLogo(png())).toBe("image/png");
    expect(sniffLogo(webp())).toBe("image/webp");
  });
  const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  it("refuses SVG, GIF, HTML and short input", () => {
    expect(sniffLogo(ascii('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(sniffLogo(ascii(`GIF89a${"0".repeat(20)}`))).toBeNull();
    expect(sniffLogo(ascii("<html><script>1</script></html>"))).toBeNull();
    expect(sniffLogo(Uint8Array.from([0x89, 0x50]))).toBeNull();
  });
});

describe("small counts", () => {
  const row = {
    day: "2026-12-06",
    views: 9,
    embedViews: 1,
    linkClicks: 2,
    signups: 3,
    tickets: 40,
    players: 4,
    potAdded: 10,
  };
  it("hides players, tickets and signups under 5 players", () => {
    expect(maskDay(row)).toEqual({
      day: "2026-12-06",
      views: 9,
      embedViews: 1,
      linkClicks: 2,
      signups: null,
      tickets: null,
      players: null,
      potAdded: "10",
    });
  });
  it("shows them from 5", () => {
    expect(maskDay({ ...row, players: 5, signups: 5 })).toMatchObject({
      players: 5,
      tickets: 40,
      signups: 5,
    });
  });
});

it("reward ids are deterministic", () => {
  expect(rewardEventId("pc_1", "W", "won")).toBe("partner:pc_1:W:won");
});
