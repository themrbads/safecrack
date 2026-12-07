// Worker error reporter (P17.06). One call from every place that catches an error we did not
// plan for: Hono's onError, cron jobs, the queue consumer, the indexer. Callers keep
// their own log line. With FEATURE_ERROR_REPORTING "on" it also sends the error to Sentry (when
// SENTRY_DSN is set) or else to PostHog as an `$exception` event (when POSTHOG_KEY is set).
// Nothing is sent otherwise. Choice and limits: docs/research/error-tracking-free.md, ADR 0035.
//
// What never leaves the Worker: request bodies, headers, cookies, wallet lists. Tags are
// short strings chosen by the caller, and every string (message, stack, tags) is redacted.
import type { Env } from "../lib/env";
import { log } from "../lib/log";

export type ErrorTags = Record<string, string | number | undefined>;

/** At most this many reports leave one isolate in a minute; the rest are only logged. */
export const REPORTS_PER_MINUTE = 20;
/** The same fingerprint is reported at most once in this window. */
export const DEDUPE_MS = 60_000;

const BASE58 = /\b[1-9A-HJ-NP-Za-km-z]{32,88}\b/g; // wallets, signatures, keys
const HEX = /\b(?:0x)?[0-9a-fA-F]{32,}\b/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const BEARER = /\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi;
const URL_QUERY = /(https?:\/\/[^\s?#"')]+)\?[^\s"')]*/g; // keep the path, drop ?api-key=...
const KEYED = /\b(api[-_]?key|token|secret|authorization|password|signature)=([^\s&"']+)/gi;

/** Strip anything that identifies a person or carries a credential. */
export function redact(text: string, max = 600): string {
  return text
    .replace(URL_QUERY, "$1?<redacted>")
    .replace(BEARER, "$1 <redacted>")
    .replace(KEYED, "$1=<redacted>")
    .replace(EMAIL, "<email>")
    .replace(HEX, "<hex>")
    .replace(BASE58, "<id>")
    .slice(0, max);
}

const first = (stack: string | undefined): string =>
  (stack ?? "")
    .split("\n")
    .find((l) => l.trim().startsWith("at "))
    ?.trim() ?? "";

/** A stable key for "the same error": its name, its message with numbers removed, its top frame. */
export function fingerprint(err: unknown, tags: ErrorTags = {}): string {
  const e = err instanceof Error ? err : new Error(String(err));
  const msg = redact(e.message, 160).replace(/\d+/g, "#");
  const where = String(tags.job ?? tags.route ?? tags.where ?? "");
  const src = `${e.name}|${msg}|${where}|${first(e.stack).replace(/:\d+:\d+\)?$/, "")}`;
  // FNV-1a: tiny and good enough for grouping (this is not a security hash).
  let h = 0x811c9dc5;
  for (let i = 0; i < src.length; i++) h = Math.imul(h ^ src.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

export interface CleanError {
  type: string;
  message: string;
  stack: string;
  fingerprint: string;
  tags: Record<string, string>;
}

export function clean(err: unknown, tags: ErrorTags = {}): CleanError {
  const e = err instanceof Error ? err : new Error(String(err));
  const safeTags: Record<string, string> = {};
  for (const [k, v] of Object.entries(tags)) {
    if (v !== undefined) safeTags[k.slice(0, 32)] = redact(String(v), 120);
  }
  return {
    type: e.name || "Error",
    message: redact(e.message),
    stack: redact(e.stack ?? "", 2_000),
    fingerprint: fingerprint(e, tags),
    tags: safeTags,
  };
}

// ---------------------------------------------------------------------------------------------
// Sinks

interface Dsn {
  url: string;
  key: string;
}

/** https://<key>@<host>/<project> → the project's envelope URL (same rule as app/src/lib/errors.ts). */
export function parseDsn(dsn: string | undefined): Dsn | null {
  if (!dsn) return null;
  try {
    const u = new URL(dsn);
    const project = u.pathname.replace(/^\//, "");
    if (u.protocol !== "https:" || !u.username || !project) return null;
    return { url: `${u.protocol}//${u.host}/api/${project}/envelope/`, key: u.username };
  } catch {
    return null;
  }
}

export function sentryEnvelope(e: CleanError, dsn: string, env: Env): string {
  const event_id = crypto.randomUUID().replace(/-/g, "");
  const event = {
    event_id,
    timestamp: Date.now() / 1000,
    platform: "javascript",
    level: "error",
    environment: env.ENVIRONMENT ?? "unknown",
    server_name: "safecrack-worker",
    fingerprint: [e.fingerprint],
    tags: e.tags,
    exception: { values: [{ type: e.type, value: e.message, stacktrace: undefined }] },
    extra: { stack: e.stack },
  };
  return `${JSON.stringify({ event_id, dsn, sent_at: new Date().toISOString() })}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(event)}`;
}

export function posthogBody(e: CleanError, env: Env): Record<string, unknown> {
  return {
    api_key: env.POSTHOG_KEY,
    event: "$exception",
    distinct_id: "safecrack-worker",
    properties: {
      $exception_list: [{ type: e.type, value: e.message, mechanism: { handled: true } }],
      $exception_fingerprint: e.fingerprint,
      $process_person_profile: false,
      environment: env.ENVIRONMENT ?? "unknown",
      stack: e.stack,
      ...e.tags,
    },
  };
}

/** Where reports go right now: "sentry", "posthog" or "log" (log only). */
export function sinkFor(env: Env): "sentry" | "posthog" | "log" {
  if (env.FEATURE_ERROR_REPORTING !== "on") return "log";
  if (parseDsn(env.SENTRY_DSN)) return "sentry";
  if (env.POSTHOG_KEY) return "posthog";
  return "log";
}

// ---------------------------------------------------------------------------------------------
// The reporter

const recent = new Map<string, number>();
let windowStart = 0;
let windowCount = 0;

/** Test hook: forget the cap and the dedupe memory. */
export function resetReporter(): void {
  recent.clear();
  windowStart = 0;
  windowCount = 0;
}

/** True when this report may leave the isolate (under the cap, and not a repeat). */
export function admit(fp: string, now = Date.now()): boolean {
  if (now - windowStart >= 60_000) {
    windowStart = now;
    windowCount = 0;
  }
  const last = recent.get(fp);
  if (last !== undefined && now - last < DEDUPE_MS) return false;
  if (windowCount >= REPORTS_PER_MINUTE) return false;
  windowCount++;
  if (recent.size >= 200) recent.delete(recent.keys().next().value as string);
  recent.set(fp, now);
  return true;
}

export interface ReportDeps {
  fetcher?: typeof fetch;
  now?: number;
}

/**
 * Report an unexpected error. Never throws and never blocks the response: the send runs under
 * ctx.waitUntil when a context is given. `tags` are short strings such as { route, job, requestId }.
 */
export function reportError(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil"> | undefined,
  err: unknown,
  tags: ErrorTags = {},
  deps: ReportDeps = {},
): Promise<void> {
  let work: Promise<void> = Promise.resolve();
  try {
    const e = clean(err, tags);
    const sink = sinkFor(env);
    if (sink !== "log" && admit(e.fingerprint, deps.now)) {
      log("info", "error.reported", { sink, fingerprint: e.fingerprint, type: e.type });
      work = send(env, sink, e, deps.fetcher ?? fetch);
      ctx?.waitUntil(work);
    }
  } catch (inner) {
    // Reporting must never be the thing that breaks a request.
    log("warn", "report.failed", { err: String(inner) });
  }
  return work;
}

async function send(
  env: Env,
  sink: "sentry" | "posthog",
  e: CleanError,
  fetcher: typeof fetch,
): Promise<void> {
  try {
    if (sink === "sentry") {
      const dsn = parseDsn(env.SENTRY_DSN) as Dsn;
      await fetcher(`${dsn.url}?sentry_key=${dsn.key}&sentry_version=7`, {
        method: "POST",
        body: sentryEnvelope(e, env.SENTRY_DSN as string, env),
      });
    } else {
      const host = (env.POSTHOG_HOST ?? "https://us.i.posthog.com").replace(/\/$/, "");
      await fetcher(`${host}/capture/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(posthogBody(e, env)),
      });
    }
  } catch (err) {
    log("warn", "report.send_failed", { sink, err: String(err) });
  }
}
