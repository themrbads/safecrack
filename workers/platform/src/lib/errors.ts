// Shared helpers: error responses in the shared API error shape.
import { apiError, ERROR_CODES, type ErrorCode, HTTP_STATUS } from "@safecrack/shared/errors";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppBindings } from "./env";
import { reportError } from "../observability/report";
import { log } from "./log";

export function errorResponse(
  c: Context<AppBindings>,
  code: ErrorCode,
  message: string,
  details?: unknown,
): Response {
  const requestId = c.get("requestId");
  return c.json(apiError(code, message, { details, requestId }), HTTP_STATUS[code] as 400);
}

/** Throw from any handler to answer with the shared error shape. */
export class ApiException extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
  }
}

const CODE_BY_STATUS = Object.fromEntries(
  ERROR_CODES.map((code) => [HTTP_STATUS[code], code]),
) as Record<number, ErrorCode>;

/** app.onError: our own exceptions keep their code, Hono's map by status, the rest are 500s. */
export function handleError(err: Error, c: Context<AppBindings>): Response {
  if (err instanceof ApiException) {
    const res = errorResponse(c, err.code, err.message, err.details);
    for (const [k, v] of Object.entries(err.headers ?? {})) res.headers.set(k, v);
    return res;
  }
  if (err instanceof HTTPException) {
    const code = CODE_BY_STATUS[err.status] ?? (err.status < 500 ? "bad_request" : "internal");
    return errorResponse(c, code, err.message || "Bad request");
  }
  log("error", "unhandled", { requestId: c.get("requestId"), err: String(err), stack: err.stack });
  let ctx: { waitUntil(p: Promise<unknown>): void } | undefined;
  try {
    ctx = c.executionCtx; // throws when there is none (some tests)
  } catch {
    ctx = undefined;
  }
  void reportError(c.env, ctx, err, { route: c.req.routePath, requestId: c.get("requestId") });
  return errorResponse(c, "internal", "Internal error");
}
