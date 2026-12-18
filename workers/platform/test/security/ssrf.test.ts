// SSRF guard: private, loopback, link-local, metadata and obfuscated addresses are refused before
// a request leaves; redirects are checked hop by hop; the body is capped.
import { describe, expect, it, vi } from "vitest";
import { assertPublicHttpsUrl, safeFetch } from "../../src/security/ssrf";

const refused = [
  "http://example.com/", // not https
  "https://localhost/",
  "https://foo.localhost/",
  "https://127.0.0.1/",
  "https://127.1/",
  "https://0x7f.0.0.1/",
  "https://2130706433/",
  "https://017700000001/",
  "https://10.0.0.5/",
  "https://172.16.0.1/",
  "https://192.168.1.1/",
  "https://169.254.169.254/latest/meta-data/",
  "https://100.64.0.1/",
  "https://0.0.0.0/",
  "https://[::1]/",
  "https://[::]/",
  "https://[fd00::1]/",
  "https://[fe80::1]/",
  "https://[::ffff:127.0.0.1]/",
  "https://[::ffff:7f00:1]/",
  "https://metadata.google.internal/",
  "https://db.internal/",
  "https://printer.local/",
  "https://intranet/",
  "https://user:pass@example.com/",
  "https://example.com:8443/",
  "ftp://example.com/",
  "file:///etc/passwd",
  "javascript:alert(1)",
  "not a url",
  "",
];

describe("assertPublicHttpsUrl", () => {
  it.each(refused)("refuses %s", (u) => {
    expect(() => assertPublicHttpsUrl(u)).toThrow("That link isn't allowed");
  });

  it("allows an ordinary public https URL, with or without the default port", () => {
    expect(assertPublicHttpsUrl("https://example.com/hook?x=1").hostname).toBe("example.com");
    expect(assertPublicHttpsUrl("https://hooks.example.org:443/a").pathname).toBe("/a");
    expect(assertPublicHttpsUrl("https://8.8.8.8/").hostname).toBe("8.8.8.8");
  });
});

describe("safeFetch", () => {
  const body = (text: string, init: ResponseInit = {}) => new Response(text, init);

  it("follows a redirect to another public host but refuses one into a private address", async () => {
    const seen: string[] = [];
    const fetcher = vi.fn(async (url: string) => {
      seen.push(url);
      if (url === "https://a.example.com/")
        return body("", { status: 302, headers: { location: "https://b.example.com/x" } });
      if (url === "https://b.example.com/x") return body("hello");
      return body("", { status: 302, headers: { location: "http://169.254.169.254/latest" } });
    }) as unknown as typeof fetch;
    const ok = await safeFetch("https://a.example.com/", { fetcher });
    expect(new TextDecoder().decode(ok.body)).toBe("hello");
    expect(seen).toEqual(["https://a.example.com/", "https://b.example.com/x"]);

    const evil = vi.fn(async () =>
      body("", { status: 301, headers: { location: "https://127.0.0.1/admin" } }),
    ) as unknown as typeof fetch;
    await expect(safeFetch("https://c.example.com/", { fetcher: evil })).rejects.toThrow(
      "That link isn't allowed",
    );
    expect(evil).toHaveBeenCalledTimes(1);
  });

  it("stops redirect loops and oversized bodies, and never auto-follows", async () => {
    const loop = vi.fn(async () =>
      body("", { status: 302, headers: { location: "https://loop.example.com/" } }),
    ) as unknown as typeof fetch;
    await expect(safeFetch("https://loop.example.com/", { fetcher: loop })).rejects.toThrow(
      "Too many redirects",
    );
    expect(vi.mocked(loop).mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
    const big = vi.fn(async () => body("x".repeat(5000))) as unknown as typeof fetch;
    await expect(
      safeFetch("https://big.example.com/", { fetcher: big, maxBytes: 1000 }),
    ).rejects.toThrow("too large");
  });
});
