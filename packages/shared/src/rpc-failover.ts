// RPC failover for the crank (ADR 0012 G, ADR 0022). Two layers, one rule set:
//   failoverFetch  a TS port of ops/rpc-failover.mjs (same answers, same tests) for anything that
//                  wants a drop-in `fetch`, such as a web3.js or @solana/kit transport;
//   RpcPool        JSON-RPC calls with a per-endpoint cooldown, a timeout, call counters for the
//                  status page and a "same endpoint as the blockhash" option for sendTransaction.
// An endpoint is skipped on 429, 403, any 5xx, a timeout or a network error. A JSON-RPC error body
// (simulation failed, account not found) is an answer, not a failure: it never fails over.

// This package compiles without the DOM or Workers type libraries (it is imported by both a browser app
// and Workers), so the few fetch types used here are declared structurally.
export interface ResponseLike {
  status: number;
  json(): Promise<unknown>;
}
export interface RequestInitLike {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: unknown;
}
export type FetchLike = (url: string, init?: RequestInitLike) => Promise<ResponseLike>;

const realFetch: FetchLike = (url, init) =>
  (globalThis as unknown as { fetch: FetchLike }).fetch(url, init);
const timeoutSignal = (ms: number): unknown =>
  (globalThis as unknown as { AbortSignal: { timeout(ms: number): unknown } }).AbortSignal.timeout(
    ms,
  );

/** Statuses that move on to the next endpoint. */
export const shouldSkip = (status: number): boolean =>
  status === 429 || status === 403 || status >= 500;

/** For logs: the host only. A malformed entry is named by position, never printed (it may carry an api key). */
export function endpointLabel(url: string, i: number): string {
  try {
    return new URL(url).host;
  } catch {
    return `endpoint ${i + 1}`;
  }
}

export interface FailoverOptions {
  /** How long a failed endpoint is tried last (default 60 s). */
  cooldownMs?: number;
  /** The real fetch (tests pass a fake). */
  fetch?: FetchLike;
  /** Called with a short message when it switches. */
  log?: (message: string) => void;
  /** Clock in ms (tests). */
  now?: () => number;
}

/** Endpoints not cooling down first, in the given order; then the cooling ones, soonest-ready first. */
function tryOrder(coolUntil: number[], t: number): number[] {
  return coolUntil
    .map((_, i) => i)
    .sort(
      (a, b) =>
        Number((coolUntil[a] as number) > t) - Number((coolUntil[b] as number) > t) ||
        ((coolUntil[a] as number) > t
          ? (coolUntil[a] as number) - (coolUntil[b] as number)
          : a - b),
    );
}

/** A `fetch` for a client that talks to one URL: it ignores the URL it is given and tries `urls` in order. */
export function failoverFetch(
  urls: readonly string[],
  opts: FailoverOptions = {},
): (endpoint: string, init?: RequestInitLike) => Promise<ResponseLike> {
  const real = opts.fetch ?? realFetch;
  const cooldown = opts.cooldownMs ?? 60_000;
  const clock = opts.now ?? Date.now;
  const log = opts.log ?? (() => {});
  const coolUntil = urls.map(() => 0);

  return async (_endpoint, init) => {
    let lastRes: ResponseLike | undefined;
    let lastErr: unknown;
    for (const i of tryOrder(coolUntil, clock())) {
      const url = urls[i] as string;
      try {
        const res = await real(url, init);
        if (!shouldSkip(res.status)) return res;
        lastRes = res;
        log(`rpc ${endpointLabel(url, i)} answered ${res.status}, trying the next endpoint`);
      } catch (e) {
        lastErr = e;
        const cause = (e as { cause?: { code?: string } })?.cause?.code;
        log(
          `rpc ${endpointLabel(url, i)} failed (${cause ?? (e as Error)?.message}), trying the next endpoint`,
        );
      }
      coolUntil[i] = clock() + cooldown;
    }
    if (lastRes) return lastRes;
    throw lastErr;
  };
}

/** A JSON-RPC error answer. Not retried on another endpoint: the chain said no. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

/** Every endpoint failed at the transport level (limit, down, timeout). Safe to back off and retry. */
export class RpcUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RpcUnavailable";
  }
}

export interface EndpointStats {
  /** Host only, never the key. */
  host: string;
  calls: number;
  failures: number;
  coolingUntil: number | null;
}

export interface RpcPoolOptions extends FailoverOptions {
  /** Per attempt, default 8 s. */
  timeoutMs?: number;
}

export interface CallOptions {
  /** Try this endpoint first and, with `only`, never any other (a send must stay with its blockhash). */
  prefer?: number;
  only?: boolean;
}

export class RpcPool {
  private readonly coolUntil: number[];
  private readonly calls: number[];
  private readonly failures: number[];
  private readonly real: FetchLike;
  private readonly cooldown: number;
  private readonly timeout: number;
  private readonly clock: () => number;
  private readonly log: (m: string) => void;
  private nextId = 1;

  constructor(
    readonly urls: readonly string[],
    opts: RpcPoolOptions = {},
  ) {
    if (urls.length === 0) throw new RpcUnavailable("no RPC endpoint configured");
    this.coolUntil = urls.map(() => 0);
    this.calls = urls.map(() => 0);
    this.failures = urls.map(() => 0);
    this.real = opts.fetch ?? realFetch;
    this.cooldown = opts.cooldownMs ?? 60_000;
    this.timeout = opts.timeoutMs ?? 8_000;
    this.clock = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
  }

  /** One JSON-RPC call. Returns the result and the index of the endpoint that answered. */
  async call<T>(
    method: string,
    params: unknown[],
    opts: CallOptions = {},
  ): Promise<{ value: T; endpoint: number }> {
    let order = tryOrder(this.coolUntil, this.clock());
    if (opts.prefer !== undefined) {
      order = opts.only ? [opts.prefer] : [opts.prefer, ...order.filter((i) => i !== opts.prefer)];
    }
    let lastStatus: number | undefined;
    for (const i of order) {
      const url = this.urls[i] as string;
      const label = endpointLabel(url, i);
      this.calls[i] = (this.calls[i] as number) + 1;
      try {
        const res = await this.real(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params }),
          signal: timeoutSignal(this.timeout),
        });
        if (shouldSkip(res.status)) {
          lastStatus = res.status;
          this.log(`rpc ${label} answered ${res.status}, trying the next endpoint`);
        } else {
          const body = (await res.json()) as {
            result?: T;
            error?: { code: number; message: string; data?: unknown };
          };
          if (body.error) throw new RpcError(body.error.code, body.error.message, body.error.data);
          return { value: body.result as T, endpoint: i };
        }
      } catch (e) {
        if (e instanceof RpcError) throw e;
        this.log(
          `rpc ${label} failed (${(e as Error)?.name ?? "error"}), trying the next endpoint`,
        );
      }
      this.failures[i] = (this.failures[i] as number) + 1;
      this.coolUntil[i] = this.clock() + this.cooldown;
    }
    throw new RpcUnavailable(
      lastStatus
        ? `every RPC endpoint failed, last status ${lastStatus}`
        : "every RPC endpoint failed",
    );
  }

  stats(): EndpointStats[] {
    const t = this.clock();
    return this.urls.map((url, i) => ({
      host: endpointLabel(url, i),
      calls: this.calls[i] as number,
      failures: this.failures[i] as number,
      coolingUntil: (this.coolUntil[i] as number) > t ? (this.coolUntil[i] as number) : null,
    }));
  }
}

/**
 * Exponential backoff with jitter, capped (brief 4: cap 60 s). `random` is injectable for tests.
 * attempt 0 is the first retry: about 1 s, then 2, 4, 8 ... up to the cap, each ±25%.
 */
export function backoffMs(
  attempt: number,
  opts: { baseMs?: number; capMs?: number; random?: () => number } = {},
): number {
  const base = opts.baseMs ?? 1_000;
  const cap = opts.capMs ?? 60_000;
  const random = opts.random ?? Math.random;
  const raw = Math.min(cap, base * 2 ** Math.max(0, attempt));
  const jitter = 1 + (random() * 2 - 1) * 0.25;
  return Math.min(cap, Math.round(raw * jitter));
}

/** `RPC_URLS="a,b"` (a secret) as a clean list: trimmed, empty entries dropped, duplicates removed. */
export function parseRpcUrls(raw: string | undefined | null): string[] {
  const seen = new Set<string>();
  for (const part of (raw ?? "").split(",")) {
    const u = part.trim();
    if (u) seen.add(u);
  }
  return [...seen];
}
