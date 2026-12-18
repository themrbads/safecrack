// Owned by workstream: embed-portal. Who may put Safecrack in a frame (ADR 0029).
// Only the widget's frame page may be framed by anyone. Everything else, the app, the API and the
// static files, may only be framed by Safecrack itself, so no site can overlay a "play" button or
// a transaction prompt on top of the real app (clickjacking).
// frame-ancestors is the modern control; X-Frame-Options is kept for old browsers on the strict side.

export const FRAME_STRICT = "frame-ancestors 'self'";

/** The widget frame page: nothing runs except our own script, nothing loads except https images. */
export const WIDGET_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src https:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors *",
].join("; ");

/** Add the strict framing rule to a response that is not part of the widget. */
export function withStrictFraming(res: Response): Response {
  // A WebSocket upgrade response cannot be copied; it has no page to frame anyway.
  if (res.status === 101) return res;
  const out = new Response(res.body, res);
  const had = out.headers.get("content-security-policy");
  // CSP policies add up (the browser enforces every one), so keep an existing one and append ours.
  if (!had?.includes("frame-ancestors")) {
    out.headers.set("content-security-policy", had ? `${had}; ${FRAME_STRICT}` : FRAME_STRICT);
  }
  out.headers.set("x-frame-options", "SAMEORIGIN");
  return out;
}

/** Headers for the widget's frame page: frameable, locked down, no cookies, nothing remembered. */
export function widgetHeaders(extra: Record<string, string> = {}): Headers {
  return new Headers({
    "content-security-policy": WIDGET_CSP,
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
    ...extra,
  });
}
