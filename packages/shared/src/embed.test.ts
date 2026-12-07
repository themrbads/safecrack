import { describe, expect, it } from "vitest";
import {
  cleanAccent,
  cleanBrand,
  cleanLogo,
  EMBED_DEFAULTS,
  embedDeepLink,
  embedQuery,
  embedSnippet,
  parseEmbedConfig,
} from "./embed";

describe("parseEmbedConfig", () => {
  it("gives the defaults for nothing", () => {
    expect(parseEmbedConfig(new URLSearchParams())).toEqual(EMBED_DEFAULTS);
    expect(parseEmbedConfig({})).toEqual(EMBED_DEFAULTS);
  });

  it("accepts good values and normalises the accent", () => {
    const cfg = parseEmbedConfig({ accent: "E0B04A", theme: "light", layout: "full", vault: "12" });
    expect(cfg).toMatchObject({ accent: "#e0b04a", theme: "light", layout: "full", vault: "12" });
  });

  it("rejects hostile accents", () => {
    for (const a of [
      "red",
      "#fff",
      "#12345g",
      "#1234567",
      "url(javascript:1)",
      "#000000;}body{x:y",
      "",
    ]) {
      expect(cleanAccent(a), a).toBeNull();
    }
  });

  it("rejects hostile brands and keeps plain ones", () => {
    expect(cleanBrand("<script>")).toBeNull();
    expect(cleanBrand("a".repeat(25))).toBeNull();
    expect(cleanBrand("line\nbreak")).toBeNull();
    expect(cleanBrand("   ")).toBeNull();
    expect(cleanBrand("  Acme Picks ")).toBe("Acme Picks");
    expect(cleanBrand("a".repeat(24))).toBe("a".repeat(24));
    expect(cleanBrand("Café ☕")).toBe("Café ☕");
  });

  it("only takes https logos", () => {
    for (const l of [
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "http://a.test/x.png",
      "https://user:pw@a.test/x.png",
      `https://a.test/${"x".repeat(300)}`,
      "//a.test/x.png",
      "not a url",
    ]) {
      expect(cleanLogo(l), l).toBeNull();
    }
    expect(cleanLogo("https://a.test/x.png")).toBe("https://a.test/x.png");
  });

  it("falls back for unknown enum and vault values", () => {
    const cfg = parseEmbedConfig({
      theme: "blue",
      layout: "x",
      lang: "de",
      vault: "../1",
      ref: "a b",
    });
    expect(cfg).toEqual(EMBED_DEFAULTS);
  });

  it("validates host and parent", () => {
    expect(
      parseEmbedConfig({ host: "Acme.Test:8080", parent: "https://acme.test:8080" }),
    ).toMatchObject({
      host: "acme.test:8080",
      parent: "https://acme.test:8080",
    });
    expect(parseEmbedConfig({ host: "a/b", parent: "https://a.test/path" })).toMatchObject({
      host: null,
      parent: null,
    });
    expect(parseEmbedConfig({ parent: "javascript:alert(1)" }).parent).toBeNull();
  });
});

describe("links and snippets", () => {
  it("builds the deep link with ref=embed, the host and an optional referral code", () => {
    expect(embedDeepLink("https://s.test", { ref: null, host: "acme.test" })).toBe(
      "https://s.test/play/?ref=embed&host=acme.test",
    );
    expect(embedDeepLink("https://s.test", { ref: "abc-1", host: null })).toBe(
      "https://s.test/r/abc-1?ref=embed",
    );
  });

  it("round-trips through the query string", () => {
    const cfg = { ...EMBED_DEFAULTS, theme: "dark" as const, accent: "#e0b04a", brand: "A&B Co" };
    const q = embedQuery(cfg);
    expect(parseEmbedConfig(new URLSearchParams(q))).toEqual(cfg);
    expect(embedQuery(EMBED_DEFAULTS)).toBe("");
  });

  it("escapes attribute values in the snippet and includes the plain-link fallback", () => {
    const html = embedSnippet("https://s.test", { brand: 'A"B&C', theme: "dark" });
    expect(html).toContain('data-brand="A&quot;B&amp;C"');
    expect(html).toContain('data-theme="dark"');
    expect(html).toContain('<a href="https://s.test/play/?ref=embed">');
    expect(html).toContain('<script async src="https://s.test/embed.js"></script>');
  });
});
