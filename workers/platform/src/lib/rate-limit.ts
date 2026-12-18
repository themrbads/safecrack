// Shared helpers: exact rate limits that hold across every Cloudflare location.
// One RateLimiter Durable Object per key ("faucet:ip:1.2.3.4"), fixed window, SQLite-backed.
// Why not the Workers Rate Limiting binding: its window is only 10 or 60 s and counts are
// per location and eventually consistent (see docs/adr/0002-platform-core.md).
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { ApiException } from "./errors";

export interface LimitResult {
  ok: boolean;
  remaining: number;
  /** Seconds until the window resets. */
  retryAfter: number;
}

interface Window {
  start: number;
  count: number;
}

export class RateLimiter extends DurableObject<Env> {
  async hit(limit: number, windowSecs: number): Promise<LimitResult> {
    const now = Date.now();
    const ms = windowSecs * 1000;
    let w = this.ctx.storage.kv.get<Window>("w");
    if (!w || now - w.start >= ms) {
      w = { start: now, count: 0 };
      // Clean up after the window so idle keys don't keep storage forever.
      await this.ctx.storage.setAlarm(now + ms);
    }
    const retryAfter = Math.max(1, Math.ceil((w.start + ms - now) / 1000));
    if (w.count >= limit) return { ok: false, remaining: 0, retryAfter };
    w.count += 1;
    this.ctx.storage.kv.put("w", w);
    return { ok: true, remaining: limit - w.count, retryAfter };
  }

  /**
   * Reserve up to `n` hits in one call (public API: one DO request per block of calls instead of
   * one per call). Returns how many were granted, 0 when the window is used up.
   */
  async take(
    n: number,
    limit: number,
    windowSecs: number,
  ): Promise<{ granted: number; retryAfter: number }> {
    const now = Date.now();
    const ms = windowSecs * 1000;
    let w = this.ctx.storage.kv.get<Window>("w");
    if (!w || now - w.start >= ms) {
      w = { start: now, count: 0 };
      await this.ctx.storage.setAlarm(now + ms);
    }
    const retryAfter = Math.max(1, Math.ceil((w.start + ms - now) / 1000));
    const granted = Math.max(0, Math.min(n, limit - w.count));
    if (granted > 0) this.ctx.storage.kv.put("w", { ...w, count: w.count + granted });
    return { granted, retryAfter };
  }

  /** Give back one hit (the work it paid for failed), within the same window. */
  /** Health probe (src/observability): proves the namespace answers. Touches no storage. */
  async ping(): Promise<true> {
    return true;
  }

  async refund(): Promise<void> {
    const w = this.ctx.storage.kv.get<Window>("w");
    if (w && w.count > 0) this.ctx.storage.kv.put("w", { ...w, count: w.count - 1 });
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

const stubFor = (env: Env, key: string) => env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(key));

/** Count one hit on `key`; throws a 429 in the shared error shape when over `limit` per window. */
export async function rateLimit(
  env: Env,
  key: string,
  limit: number,
  windowSecs: number,
  message = "Slow down a little",
): Promise<LimitResult> {
  const r = await stubFor(env, key).hit(limit, windowSecs);
  if (!r.ok) {
    throw new ApiException(
      "rate_limited",
      message,
      { retryAfter: r.retryAfter },
      {
        "retry-after": String(r.retryAfter),
      },
    );
  }
  return r;
}

/** Reserve up to `n` hits on `key` at once (see RateLimiter.take). Never throws on a full window. */
export async function takeLimit(
  env: Env,
  key: string,
  n: number,
  limit: number,
  windowSecs: number,
): Promise<{ granted: number; retryAfter: number }> {
  return stubFor(env, key).take(n, limit, windowSecs);
}

/** Undo one rateLimit() hit on `key`, e.g. when the faucet send it allowed then failed. */
export async function refundLimit(env: Env, key: string): Promise<void> {
  await stubFor(env, key).refund();
}

/**
 * A global daily budget (one key for everyone), e.g. "budget:relay". Same object as a limit, with
 * a 24 h window, so it caps the total cost an attacker can cause however many wallets or IPs
 * they use. Answers 503 because the service, not the caller, is out of room.
 */
export async function spendBudget(env: Env, name: string, perDay: number): Promise<void> {
  const r = await stubFor(env, `budget:${name}`).hit(perDay, 24 * 3600);
  if (!r.ok) {
    throw new ApiException(
      "upstream_unavailable",
      "Daily limit reached on devnet, try again tomorrow",
      { retryAfter: r.retryAfter },
      { "retry-after": String(r.retryAfter) },
    );
  }
}

// Per-isolate limiter for frequent read endpoints (/state?owner polls every few seconds).
// A Durable Object hit per poll would use up the free plan's 100k DO requests a day with a handful
// of players, so reads get this cheaper speed bump; anything that spends SOL or writes D1 uses the
// exact limiter above. Requests from one IP mostly land in the same location and isolate.
const local = new Map<string, Window>();
const LOCAL_MAX_KEYS = 10_000;

export function localLimit(key: string, limit: number, windowSecs: number): void {
  const now = Date.now();
  let w = local.get(key);
  if (!w || now - w.start >= windowSecs * 1000) {
    if (local.size >= LOCAL_MAX_KEYS) local.clear();
    w = { start: now, count: 0 };
    local.set(key, w);
  }
  if (w.count >= limit) {
    const retryAfter = Math.max(1, Math.ceil((w.start + windowSecs * 1000 - now) / 1000));
    throw new ApiException(
      "rate_limited",
      "Slow down a little",
      { retryAfter },
      { "retry-after": String(retryAfter) },
    );
  }
  w.count += 1;
}

export function resetLocalLimits(): void {
  local.clear();
}
