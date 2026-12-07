import { describe, expect, it } from "vitest";
import { DevError, failure, registerBody } from "./api";
import { operationsOf } from "./Docs";
import { readDraft } from "./EmbedBuilder";

const draft = { layout: "full", theme: "auto", lang: "en", accent: "", brand: "", logo: "", ref: "" } as const;

describe("widget builder settings", () => {
  it("leaves empty optional fields out and reports nothing", () => {
    const r = readDraft(draft);
    expect(r.errors).toEqual({});
    expect(r.cfg).toMatchObject({ accent: null, brand: null, logo: null, ref: null });
  });

  it("keeps good values", () => {
    const r = readDraft({ ...draft, accent: "E0B04A", brand: "Sol Weekly", logo: "https://example.com/l.png", ref: "my-code" });
    expect(r.errors).toEqual({});
    expect(r.cfg).toMatchObject({ accent: "#e0b04a", brand: "Sol Weekly", ref: "my-code" });
  });

  it("names each bad value and drops it", () => {
    const r = readDraft({ ...draft, accent: "red", brand: "<b>x</b>", logo: "javascript:alert(1)", ref: "a" });
    expect(Object.keys(r.errors).sort()).toEqual(["accent", "brand", "logo", "ref"]);
    expect(r.cfg).toMatchObject({ accent: null, brand: null, logo: null, ref: null });
  });
});

describe("OpenAPI list", () => {
  it("flattens paths, sorts by tag then path, and flags the ones that need a key", () => {
    const ops = operationsOf({
      paths: {
        "/b": { get: { summary: "B", tags: ["vaults"], security: [{ key: [] }] } },
        "/a": { get: { summary: "A", tags: ["vaults"] }, post: { tags: ["meta"] } },
        "/skip": { parameters: [], get: "nope" },
      },
    });
    expect(ops.map((o) => `${o.tag} ${o.method} ${o.path}`)).toEqual(["meta post /a", "vaults get /a", "vaults get /b"]);
    expect(ops.find((o) => o.path === "/b")?.needsKey).toBe(true);
    expect(ops.find((o) => o.path === "/a" && o.method === "get")?.needsKey).toBe(false);
  });

  it("survives a document that is not one", () => {
    expect(operationsOf(null)).toEqual([]);
    expect(operationsOf({ paths: "x" })).toEqual([]);
    expect(operationsOf({ paths: { "/x": { get: { summary: 5, tags: [7] } } } })).toEqual([
      { method: "get", path: "/x", summary: "", tag: "other", needsKey: false },
    ]);
  });
});

describe("failure text", () => {
  it("never shows a server's own words for a 5xx", () => {
    expect(failure(new DevError("SQLITE_ERROR table api_keys", 500))).toBe("Safecrack had a problem on its side. Try again in a minute.");
  });
  it("tells a limited developer how long to wait", () => {
    expect(failure(new DevError("x", 429, 30))).toBe("Too many requests. Try again in 30 seconds.");
    expect(failure(new DevError("x", 429))).toContain("Wait a minute");
  });
  it("says when it could not reach the server, and passes a 4xx message through", () => {
    expect(failure(new DevError("x", 0))).toContain("Can't reach Safecrack");
    expect(failure(new DevError("You already have 3 live keys", 409))).toBe("You already have 3 live keys");
  });
});

describe("register request", () => {
  it("carries the human check token and the terms, and leaves the token out when there is none", () => {
    expect(registerBody({ name: "Acme", turnstileToken: "tok" })).toEqual({ name: "Acme", acceptTerms: true, turnstileToken: "tok" });
    expect(registerBody({ name: "Acme", turnstileToken: "" })).toEqual({ name: "Acme", acceptTerms: true });
    expect(registerBody({ name: "Acme" })).toEqual({ name: "Acme", acceptTerms: true });
  });
});
