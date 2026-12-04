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

  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

/** Count one hit on `key`; throws a 429 in the shared error shape when over `limit` per window. */
export async function rateLimit(
  env: Env,
  key: string,
  limit: number,
  windowSecs: number,
  message = "Slow down a little",
): Promise<LimitResult> {
  const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(key));
  const r = await stub.hit(limit, windowSecs);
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
