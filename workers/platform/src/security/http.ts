// HTTP hardening: security headers on API and app responses, and the cross-site write check.
// Headers: CSP (report-only until FEATURE_CSP_ENFORCE is "on"), HSTS, nosniff, Referrer-Policy,
// Permissions-Policy, COOP. The static ones for the landing page also live in app/public/_headers.
import type { MiddlewareHandler } from "hono";
import type { AppBindings, Env } from "../lib/env";
import { errorResponse } from "../lib/errors";
import { localLimit } from "../lib/rate-limit";
import { flagOn } from "./flags";

/** sha256 of the inline theme script in app/play/index.html (test: headers.test.ts keeps it in step). */
export const THEME_SCRIPT_HASH = "sha256-I50p2ZkfjnO4t/VIm7MJly/cMpwkLNgaYxsxKmqbt1k=";

/** What the app loads (docs/research/csp-for-the-app.md). Every host here has a reason. */
const APP_CSP_DIRECTIVES: readonly string[] = [
  "default-src 'self'",
  `script-src 'self' ${THEME_SCRIPT_HASH} https://challenges.cloudflare.com https://us-assets.i.posthog.com`,
  // React sets style attributes, so style-src allows inline styles; scripts stay strict.
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  // The Worker itself (API and WebSockets), PostHog, Sentry ingest, and Solana RPC from wallets.
  "connect-src 'self' wss: https://us.i.posthog.com https://us-assets.i.posthog.com https://*.ingest.sentry.io https://*.helius-rpc.com https://api.devnet.solana.com",
  "frame-src https://challenges.cloudflare.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  // Only Safecrack itself may frame the app (the widget's own frame page has its own rules, ADR 0029).
  "frame-ancestors 'self'",
];

const REPORT_PATH = "/api/v1/csp-report";

export const appCsp = (): string => [...APP_CSP_DIRECTIVES, `report-uri ${REPORT_PATH}`].join("; ");
/** API answers are JSON: they load nothing. */
export const API_CSP = "default-src 'none'; frame-ancestors 'self'";

const STATIC_HEADERS: Record<string, string> = {
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  // Wallet and sign-in popups need window.opener to survive, hence allow-popups.
  "cross-origin-opener-policy": "same-origin-allow-popups",
};

/** A route may tighten these (the partner outbound link sends no referrer at all); keep its value. */
const ROUTE_MAY_TIGHTEN = new Set(["referrer-policy"]);

function setStatic(headers: Headers): void {
  for (const [k, v] of Object.entries(STATIC_HEADERS)) {
    if (ROUTE_MAY_TIGHTEN.has(k) && headers.get(k) === "no-referrer") continue;
    headers.set(k, v);
  }
}

/** Set the headers on a response (a copy when the original is immutable). */
export function withSecurityHeaders(
  res: Response,
  env: Partial<Pick<Env, "FEATURE_CSP_ENFORCE">>,
  kind: "api" | "app",
): Response {
  const out = new Response(res.body, res);
  setStatic(out.headers);
  if (kind === "api") {
    // A route that sets its own policy (the image route adds sandbox) keeps it.
    if (!out.headers.has("content-security-policy"))
      out.headers.set("content-security-policy", API_CSP);
  } else {
    // Only HTML documents carry the page policy.
    const html = (out.headers.get("content-type") ?? "").includes("text/html");
    if (html) {
      const name = flagOn(env, "FEATURE_CSP_ENFORCE")
        ? "content-security-policy"
        : "content-security-policy-report-only";
      out.headers.set(name, appCsp());
    }
  }
  return out;
}

/** app.use("/api/*"): headers on every API answer, including errors. */
export const apiHeaders: MiddlewareHandler<AppBindings> = async (c, next) => {
  await next();
  // A WebSocket upgrade (101) answer has immutable headers and isn't a document.
  if (c.res.status === 101) return;
  try {
    setStatic(c.res.headers);
    if (!c.res.headers.has("content-security-policy")) {
      c.res.headers.set("content-security-policy", API_CSP);
    }
  } catch {
    c.res = withSecurityHeaders(c.res, {}, "api");
  }
};

// ---------- cross-site writes ----------

const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/**
 * Writes that are cross-origin or carry no browser by design: the cookie-free game endpoints
 * (open CORS, nothing ambient to ride on), server-to-server webhooks, and the CSP report beacon.
 */
// /actions/ is the Blink buy: dial.to and X call it cross-site on purpose.
const OPEN_WRITE_PREFIXES = [
  "/api/v1/game/",
  "/api/v1/internal/",
  "/api/v1/csp-report",
  "/api/v1/actions/",
];

/**
 * CSRF on top of SameSite=Lax: a write whose Sec-Fetch-Site says cross-site, or whose Origin is
 * another host, is refused. A request with neither header isn't from a browser (browsers always
 * send one), so it has no ambient cookie to abuse and passes.
 */
export const sameOriginWrites: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!WRITES.has(c.req.method) || OPEN_WRITE_PREFIXES.some((p) => c.req.path.startsWith(p))) {
    return next();
  }
  const site = c.req.header("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return errorResponse(c, "forbidden", "Cross-site request refused");
  }
  const origin = c.req.header("origin");
  if (origin) {
    let host: string | null = null;
    try {
      host = new URL(origin).host;
    } catch {
      host = null;
    }
    if (host !== new URL(c.req.url).host) {
      return errorResponse(c, "forbidden", "Cross-site request refused");
    }
  }
  return next();
};

// ---------- write backstop ----------

/** Writes one session (or, without a cookie, one network address) may make a minute, in total. */
export const WRITE_BACKSTOP_PER_MINUTE = 120;
const BACKSTOP_SKIP = [
  "/api/v1/game/",
  "/api/v1/internal/",
  "/api/v1/csp-report",
  "/api/v1/actions/",
];

/**
 * A cheap per-isolate cap on every write route that has no limit of its own (the rate-limit
 * table in test/security/rate-limit-table.test.ts lists which). It only runs when
 * FEATURE_ABUSE_RULES is "on". The key is the first 16 characters of the session token, or the
 * network address; the token itself is never kept.
 */
export const writeBackstop: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (
    !flagOn(c.env, "FEATURE_ABUSE_RULES") ||
    !WRITES.has(c.req.method) ||
    BACKSTOP_SKIP.some((p) => c.req.path.startsWith(p))
  ) {
    return next();
  }
  const token = /(?:^|;\s*)__Host-sc_session=([^;]+)/.exec(c.req.header("cookie") ?? "")?.[1];
  const who = token
    ? `s:${token.slice(0, 16)}`
    : `ip:${c.req.header("cf-connecting-ip") ?? "local"}`;
  localLimit(`backstop:${who}`, WRITE_BACKSTOP_PER_MINUTE, 60);
  return next();
};
