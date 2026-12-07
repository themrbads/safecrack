// Output encoding: the API returns user text as JSON strings (never HTML), and the app renders
// text through React, which escapes. This test pushes a corpus of XSS payloads through the
// posting routes and checks three things: the API stores and returns the text unchanged as JSON
// with a JSON content type and nosniff, no response is ever served as HTML, and the app source
// has no raw-HTML sinks (dangerouslySetInnerHTML, innerHTML, document.write).
import { describe, expect, it } from "vitest";
import { api } from "../helpers";
import { cid, player } from "../discussions-helpers";

export const XSS_CORPUS = [
  "<script>alert(1)</script>",
  '"><img src=x onerror=alert(1)>',
  "<svg/onload=alert(1)>",
  "javascript:alert(1)",
  "<iframe src=javascript:alert(1)>",
  "';alert(String.fromCharCode(88,83,83))//",
  '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>',
  "{{constructor.constructor('alert(1)')()}}",
  "<style>@import 'https://evil.example/x.css'</style>",
  "‮txt.exe", // right-to-left override
];

describe("XSS corpus through the API", () => {
  it("posts come back as JSON text, byte for byte, never as markup the browser would run", async () => {
    const p = await player();
    for (const payload of XSS_CORPUS) {
      const res = await api("/api/v1/posts", {
        cookie: p.cookie,
        body: { clientId: cid(), body: payload },
      });
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      const text = await res.text();
      // A held or blocked payload is fine; one that was stored must round-trip as a JSON string.
      if (res.status === 200 || res.status === 201) {
        const stored = (JSON.parse(text) as { post: { body: string } }).post.body;
        expect(stored).toBe(payload);
      }
    }
  });

  it("no API route answers with an HTML content type", async () => {
    for (const path of [
      "/api/v1/health",
      "/api/v1/nope",
      "/api/v1/openapi.json",
      `/api/v1/posts/${"<script>"}`,
    ]) {
      const res = await api(path);
      expect(res.headers.get("content-type") ?? "").not.toContain("text/html");
    }
  });
});

describe("the app has no raw HTML sinks", () => {
  const app = import.meta.glob("../../../../app/src/**/*.{ts,tsx}", {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>;

  /**
   * Reviewed by hand: both build markup only from constants and numbers in the file itself, never
   * from API data or the URL (landing.ts is the static marketing page, vault.ts draws one fixed SVG).
   */
  // Hand-reviewed: constants only, or text run through an escaping helper (landing-tour.ts esc()).
  const REVIEWED = ["app/src/landing.ts", "app/src/landing-tour.ts", "app/src/lib/vault.ts"];

  it("never uses dangerouslySetInnerHTML, innerHTML, outerHTML or document.write outside tests", () => {
    const hits: string[] = [];
    for (const [file, src] of Object.entries(app)) {
      if (/\.test\.|\/test\/|e2e/.test(file)) continue;
      if (REVIEWED.some((r) => file.endsWith(r))) continue;
      if (
        /dangerouslySetInnerHTML|\.innerHTML\s*=|\.outerHTML\s*=|document\.write\(|insertAdjacentHTML/.test(
          src,
        )
      ) {
        hits.push(file.replace("../../../../", ""));
      }
    }
    expect(hits).toEqual([]);
  });
});
