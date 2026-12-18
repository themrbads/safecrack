// A CSP check for e2e. `vite preview` sends no security headers, so this adds the app's policy as
// a Content-Security-Policy-Report-Only header on the page itself and records every
// `securitypolicyviolation` the browser raises (the same text as workers/platform/src/security/http.ts). A spec calls `watchCsp(page)` before it navigates
// and `expectNoCsp(page)` at the end of a flow. Keep APP_CSP in step with the Worker's header.
import { expect, type Page } from "@playwright/test";

export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self' 'sha256-I50p2ZkfjnO4t/VIm7MJly/cMpwkLNgaYxsxKmqbt1k=' https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' wss: https://us.i.posthog.com https://us-assets.i.posthog.com https://*.ingest.sentry.io https://*.helius-rpc.com https://api.devnet.solana.com",
  "frame-src https://challenges.cloudflare.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

export async function watchCsp(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    // Playwright reads the page by evaluating strings, which a policy without 'unsafe-eval' reports as
    // blockedURI "eval". That is the test tool, not the app (a spec checks the build has no eval).
    document.addEventListener("securitypolicyviolation", (e) => {
      // The specs abort the Google Fonts requests; Chrome then reports that stylesheet URL under connect-src.
      // A real load passes style-src, which allows it, so it is not an app violation.
      const abortedFont = e.violatedDirective.startsWith("connect-src") && e.blockedURI.startsWith("https://fonts.googleapis.com/");
      if (e.blockedURI !== "eval" && !abortedFont) w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  await page.route(
    (url) => url.pathname.startsWith("/play"),
    async (route) => {
      const req = route.request();
      if (req.resourceType() !== "document") return route.fallback();
      const res = await route.fetch();
      await route.fulfill({ response: res, headers: { ...res.headers(), "content-security-policy-report-only": APP_CSP } });
    },
  );
}

export async function expectNoCsp(page: Page) {
  const seen = await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []);
  expect(seen, "CSP violations").toEqual([]);
}
