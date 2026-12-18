import {
  ApiError,
  AuthError,
  NetworkError,
  NotFoundError,
  RateLimitError,
  SafecrackError,
} from "./errors.js";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HttpOptions {
  apiKey: string;
  /** API origin. Default: the staging API until production has its own domain. */
  baseUrl?: string;
  /** Your own `fetch` (proxies, tests). Default: the global one. */
  fetch?: FetchLike;
  /** Retries after a 429, a 5xx or a dropped connection. Default 2. */
  maxRetries?: number;
  /** Per-attempt timeout. Default 30 000. */
  timeoutMs?: number;
  /** Longest a `Retry-After` is obeyed. Longer than this throws the 429 instead. Default 30 000. */
  maxRetryDelayMs?: number;
  /** For tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** For tests. 0 to 1. */
  random?: () => number;
}

export const DEFAULT_BASE_URL = "https://safecrack-staging.playsafecrack.workers.dev";
const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
const BASE_DELAY_MS = 500;
const MAX_JITTER_MS = 8_000;

export const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });

/** `Retry-After` is seconds or an HTTP date. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - now) / 1000));
}

export interface RequestOptions {
  query?: Record<string, string | number | undefined>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}
export interface HttpResult {
  status: number;
  headers: Headers;
  response: Response;
}

export class Http {
  readonly baseUrl: string;
  private readonly fetchFn: FetchLike;
  private readonly o: Required<Pick<HttpOptions, "maxRetries" | "timeoutMs" | "maxRetryDelayMs">> &
    HttpOptions;

  constructor(options: HttpOptions) {
    if (!options.apiKey) throw new SafecrackError("apiKey is required");
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    const f = options.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : undefined);
    if (!f) throw new SafecrackError("No fetch found: pass `fetch` in the options");
    this.fetchFn = f;
    this.o = { maxRetries: 2, timeoutMs: 30_000, maxRetryDelayMs: 30_000, ...options };
  }

  url(path: string, query?: RequestOptions["query"]): string {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) qs.set(k, String(v));
    const s = qs.toString();
    return `${this.baseUrl}/api/v1/public${path}${s ? `?${s}` : ""}`;
  }

  /** One call with retries. Returns the response when it is 2xx or 304; throws a typed error otherwise. */
  async send(path: string, opts: RequestOptions = {}): Promise<HttpResult> {
    const sleep = this.o.sleep ?? defaultSleep;
    const random = this.o.random ?? Math.random;
    const url = this.url(path, opts.query);
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.once(url, opts);
      } catch (e) {
        if (opts.signal?.aborted) throw e;
        if (attempt < this.o.maxRetries) {
          await sleep(jitter(attempt, random), opts.signal);
          continue;
        }
        throw new NetworkError(`Could not reach ${this.baseUrl}`, e);
      }
      if (res.ok || res.status === 304)
        return { status: res.status, headers: res.headers, response: res };
      const err = await toError(res);
      if (RETRY_STATUS.has(res.status) && attempt < this.o.maxRetries) {
        const hinted =
          err instanceof RateLimitError
            ? err.retryAfterSecs
            : parseRetryAfter(res.headers.get("retry-after"));
        const wait = hinted !== undefined ? hinted * 1000 : jitter(attempt, random);
        if (wait <= this.o.maxRetryDelayMs) {
          await sleep(wait + (hinted !== undefined ? Math.floor(random() * 250) : 0), opts.signal);
          continue;
        }
      }
      throw err;
    }
  }

  async json<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const r = await this.send(path, opts);
    return (await r.response.json()) as T;
  }

  private async once(url: string, opts: RequestOptions): Promise<Response> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.o.timeoutMs);
    const onAbort = () => ctl.abort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await this.fetchFn(url, {
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${this.o.apiKey}`,
          ...opts.headers,
        },
        signal: ctl.signal,
      });
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    }
  }
}

/** Full jitter: a random wait up to an exponentially growing cap. */
function jitter(attempt: number, random: () => number): number {
  return Math.floor(random() * Math.min(MAX_JITTER_MS, BASE_DELAY_MS * 2 ** attempt));
}

async function toError(res: Response): Promise<ApiError> {
  let code = "error";
  let message = `HTTP ${res.status}`;
  let requestId: string | undefined = res.headers.get("x-request-id") ?? undefined;
  let details: unknown;
  try {
    const body = (await res.json()) as {
      error?: { code?: string; message?: string; requestId?: string; details?: unknown };
    };
    if (body.error) {
      code = body.error.code ?? code;
      message = body.error.message ?? message;
      requestId = body.error.requestId ?? requestId;
      details = body.error.details;
    }
  } catch {
    // not JSON: keep the status text
  }
  if (res.status === 429) {
    return new RateLimitError(
      message,
      code,
      parseRetryAfter(res.headers.get("retry-after")),
      requestId,
      details,
    );
  }
  if (res.status === 401 || res.status === 403)
    return new AuthError(message, res.status, code, requestId, details);
  if (res.status === 404) return new NotFoundError(message, 404, code, requestId, details);
  return new ApiError(message, res.status, code, requestId, details);
}
