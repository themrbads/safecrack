// Shared helpers: structured JSON logger. Workers Logs indexes the JSON fields.
// Never log secrets, cookies, signatures of sign-in messages or request bodies.
import type { MiddlewareHandler } from "hono";
import type { AppBindings } from "./env";

type Level = "debug" | "info" | "warn" | "error";

export function log(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ level, msg, ts: new Date().toISOString(), ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

/** Request id (cf-ray when present) on the context and the response, plus one log line per request. */
export const requestLog: MiddlewareHandler<AppBindings> = async (c, next) => {
  const requestId = c.req.header("cf-ray") ?? crypto.randomUUID();
  c.set("requestId", requestId);
  const started = Date.now();
  await next();
  c.header("x-request-id", requestId);
  const status = c.res.status;
  log(status >= 500 ? "error" : status >= 400 ? "warn" : "info", "request", {
    requestId,
    method: c.req.method,
    path: c.req.path,
    route: c.req.routePath,
    status,
    ms: Date.now() - started,
  });
};
