// Shared helpers: error responses in the shared API error shape.
import { apiError, type ErrorCode, HTTP_STATUS } from "@safecrack/shared/errors";
import type { Context } from "hono";
import type { AppBindings } from "./env";

export function errorResponse(
  c: Context<AppBindings>,
  code: ErrorCode,
  message: string,
  details?: unknown,
): Response {
  const requestId = c.get("requestId");
  return c.json(apiError(code, message, { details, requestId }), HTTP_STATUS[code] as 400);
}
