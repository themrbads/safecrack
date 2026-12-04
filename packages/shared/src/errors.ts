/** Shared API error shape. Every non-2xx JSON response from the platform uses it. */
export const ERROR_CODES = [
  "bad_request",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "rate_limited",
  "internal",
  "upstream_unavailable",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiError {
  error: { code: string; message: string; details?: unknown; requestId?: string };
}

export const HTTP_STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  internal: 500,
  upstream_unavailable: 503,
};

export function apiError(
  code: ErrorCode,
  message: string,
  opts: { details?: unknown; requestId?: string } = {},
): ApiError {
  const error: ApiError["error"] = { code, message };
  if (opts.details !== undefined) error.details = opts.details;
  if (opts.requestId !== undefined) error.requestId = opts.requestId;
  return { error };
}
