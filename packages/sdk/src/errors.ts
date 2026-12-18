/** Every error this package throws extends `SafecrackError`, so one `instanceof` catches them all. */
export class SafecrackError extends Error {
  override name = "SafecrackError";
}

/** The API answered with an error status. `code` is the API's own error code, e.g. `rate_limited`. */
export class ApiError extends SafecrackError {
  override name = "ApiError";
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly requestId?: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** 401 or 403: the key is missing, wrong, revoked, or lacks the scope for this route. */
export class AuthError extends ApiError {
  override name = "AuthError";
}

/** 404. Also what a private profile or a hidden player looks like. */
export class NotFoundError extends ApiError {
  override name = "NotFoundError";
}

/** 429. `retryAfterSecs` is the server's `Retry-After`, when it sent one. */
export class RateLimitError extends ApiError {
  override name = "RateLimitError";
  constructor(
    message: string,
    code: string,
    readonly retryAfterSecs: number | undefined,
    requestId?: string,
    details?: unknown,
  ) {
    super(message, 429, code, requestId, details);
  }
}

/** The request never got an answer (offline, DNS, timeout). */
export class NetworkError extends SafecrackError {
  override name = "NetworkError";
  constructor(
    message: string,
    override readonly cause?: unknown,
  ) {
    super(message);
  }
}

export type WebhookFailure = "malformed" | "stale" | "mismatch" | "bad_body";

/** A webhook did not check out. Answer it with 400 and do nothing with the body. */
export class WebhookSignatureError extends SafecrackError {
  override name = "WebhookSignatureError";
  constructor(readonly reason: WebhookFailure) {
    super(`Webhook rejected: ${reason}`);
  }
}
