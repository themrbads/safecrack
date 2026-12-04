// Error tracking. PostHog captures uncaught errors itself (capture_exceptions); when
// VITE_SENTRY_DSN is set, errors also go to Sentry through its envelope endpoint, without
// loading the Sentry SDK. Nothing is sent when neither is configured.

import { captureError } from "./analytics";

interface Dsn {
  url: string;
  key: string;
}

/** https://<key>@<host>/<project> → the project's envelope URL. */
export function parseDsn(dsn: string | undefined): Dsn | null {
  if (!dsn) return null;
  try {
    const u = new URL(dsn);
    const project = u.pathname.replace(/^\//, "");
    if (!u.username || !project) return null;
    return { url: `${u.protocol}//${u.host}/api/${project}/envelope/`, key: u.username };
  } catch {
    return null;
  }
}

/** The envelope Sentry expects: a header line, an item header line and the event. */
export function envelope(err: unknown, dsn: string, release?: string): string {
  const e = err instanceof Error ? err : new Error(String(err));
  const event_id = crypto.randomUUID().replace(/-/g, "");
  const event = {
    event_id,
    timestamp: Date.now() / 1000,
    platform: "javascript",
    release,
    request: { url: location.href.split("?")[0] },
    exception: {
      values: [{ type: e.name, value: e.message, stacktrace: e.stack ? { frames: [{ filename: e.stack.slice(0, 2000) }] } : undefined }],
    },
  };
  return `${JSON.stringify({ event_id, dsn, sent_at: new Date().toISOString() })}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(event)}`;
}

const sentry = parseDsn(import.meta.env.VITE_SENTRY_DSN);
let sent = 0;

/** Report one error to whatever is configured. At most 20 to Sentry per page load. */
export function reportError(err: unknown, where?: string) {
  captureError(err, where ? { where } : undefined);
  if (!sentry || sent >= 20) return;
  sent++;
  fetch(`${sentry.url}?sentry_key=${sentry.key}&sentry_version=7`, {
    method: "POST",
    body: envelope(err, import.meta.env.VITE_SENTRY_DSN, import.meta.env.VITE_RELEASE),
    keepalive: true,
  }).catch(() => {});
}

export function watchErrors() {
  if (!sentry) return; // PostHog's exception autocapture covers the rest
  addEventListener("error", (e) => reportError(e.error ?? e.message, "window"));
  addEventListener("unhandledrejection", (e) => reportError(e.reason, "promise"));
}
