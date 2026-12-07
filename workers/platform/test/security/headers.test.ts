// Security headers (ADR 0036 D): API answers, the app shell, report-only until the flag is on,
// the inline theme script's hash kept in step with app/play/index.html, and the CSP beacon.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { api } from "../helpers";
import { API_CSP, appCsp, THEME_SCRIPT_HASH, withSecurityHeaders } from "../../src/security/http";
import { directiveOf } from "../../src/routes/security";
import { callWith } from "./helpers";

describe("security headers", () => {
  it("every API answer, including errors, carries the set", async () => {
    for (const path of ["/api/v1/health", "/api/v1/nope", "/api/v1/play-limits/me"]) {
      const res = await api(path);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("strict-transport-security")).toContain("max-age=31536000");
      expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
      expect(res.headers.get("permissions-policy")).toContain("camera=()");
      expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
      expect(res.headers.get("content-security-policy")).toBe(API_CSP);
    }
  });

  it("the app policy is report-only until FEATURE_CSP_ENFORCE is exactly 'on'", () => {
    const page = () => new Response("<html></html>", { headers: { "content-type": "text/html" } });
    const report = withSecurityHeaders(page(), {}, "app");
    expect(report.headers.get("content-security-policy")).toBeNull();
    expect(report.headers.get("content-security-policy-report-only")).toBe(appCsp());
    for (const v of ["ON", "true", "1", "off", ""]) {
      const r = withSecurityHeaders(page(), { FEATURE_CSP_ENFORCE: v }, "app");
      expect(r.headers.get("content-security-policy")).toBeNull();
    }
    const enforced = withSecurityHeaders(page(), { FEATURE_CSP_ENFORCE: "on" }, "app");
    expect(enforced.headers.get("content-security-policy")).toBe(appCsp());
    expect(enforced.headers.get("content-security-policy-report-only")).toBeNull();
    // Files that aren't documents (scripts, images) carry no page policy.
    const js = withSecurityHeaders(
      new Response("x", { headers: { "content-type": "text/javascript" } }),
      {},
      "app",
    );
    expect(js.headers.get("content-security-policy-report-only")).toBeNull();
    expect(js.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("the policy names no wildcard script source and forbids framing and plugins", () => {
    const csp = appCsp();
    const script = csp.split("; ").find((d) => d.startsWith("script-src")) ?? "";
    expect(script).not.toMatch(/\*|unsafe-inline|unsafe-eval/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("report-uri /api/v1/csp-report");
  });

  it("the theme script hash matches the script in app/play/index.html", async () => {
    const html = Object.values(
      import.meta.glob("../../../../app/play/index.html", {
        query: "?raw",
        import: "default",
        eager: true,
      }),
    )[0] as string;
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1] as string);
    expect(inline).toHaveLength(1);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(inline[0]));
    const hash = `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
    expect(THEME_SCRIPT_HASH).toBe(hash);
  });
});

describe("POST /api/v1/csp-report", () => {
  const beacon = (body: unknown) =>
    callWith(
      "/api/v1/csp-report",
      {},
      {
        body,
        headers: { "content-type": "application/csp-report" },
        ip: `10.30.0.${Math.floor(Math.random() * 250)}`,
      },
    );

  it("reads both report formats and only keeps a directive name", () => {
    expect(
      directiveOf({
        "csp-report": {
          "violated-directive": "script-src-elem 'self'",
          "blocked-uri": "https://evil.test/?token=1",
        },
      }),
    ).toBe("script-src-elem");
    expect(directiveOf([{ type: "csp-violation", body: { effectiveDirective: "img-src" } }])).toBe(
      "img-src",
    );
    expect(
      directiveOf({ "csp-report": { "violated-directive": "<script>alert(1)</script>" } }),
    ).toBeNull();
    expect(directiveOf("junk")).toBeNull();
    expect(directiveOf(null)).toBeNull();
  });

  it("counts per day and directive, answers 204, and stores no URL", async () => {
    const res = await beacon({
      "csp-report": {
        "effective-directive": "img-src",
        "blocked-uri": "https://secret.example/path?x=1",
        "document-uri": "https://safecrack.test/play/me",
      },
    });
    expect(res.status).toBe(204);
    await beacon({ "csp-report": { "effective-directive": "img-src" } });
    const row = await env.DB.prepare(
      "SELECT SUM(count) AS n FROM csp_counts WHERE directive = 'img-src'",
    ).first<{ n: number }>();
    expect(row?.n).toBeGreaterThanOrEqual(2);
    const dump = await env.DB.prepare("SELECT * FROM csp_counts").all();
    expect(JSON.stringify(dump.results)).not.toContain("secret.example");
  });

  it("answers 204 to garbage and never errors", async () => {
    const res = await callWith(
      "/api/v1/csp-report",
      {},
      { method: "POST", headers: { "content-type": "text/plain" }, body: undefined },
    );
    expect(res.status).toBe(204);
  });
});
