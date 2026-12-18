import { describe, expect, it } from "vitest";
import { PredictionCard } from "../src/card.js";

describe("PredictionCard", () => {
  it("builds the embed url with validated options", () => {
    const url = new PredictionCard({
      baseUrl: "https://api.test/",
      vault: "227",
      theme: "dark",
      accent: "#e0b04a",
      brand: "x".repeat(40),
      layout: "compact",
    }).url();
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://api.test/embed/vault");
    expect(u.searchParams.get("vault")).toBe("227");
    expect(u.searchParams.get("accent")).toBe("#e0b04a");
    expect(u.searchParams.get("brand")).toHaveLength(24);
  });

  it("drops hostile values instead of passing them on", () => {
    const u = new URL(
      new PredictionCard({
        baseUrl: "https://api.test",
        vault: "1;alert(1)",
        accent: "red;}</style>",
        lang: "<x>",
      }).url(),
    );
    expect(u.searchParams.get("vault")).toBe("current");
    expect(u.searchParams.has("accent")).toBe(false);
    expect(u.searchParams.has("lang")).toBe(false);
  });

  it("escapes attributes in the snippet", () => {
    const html = new PredictionCard({ baseUrl: "https://api.test", brand: 'a"b<c&d' }).html();
    expect(html).toContain('data-brand="a&quot;b&lt;c&amp;d"');
    expect(html).toContain('<script async src="https://api.test/embed.js"></script>');
    expect(html).not.toContain('a"b');
  });
});
