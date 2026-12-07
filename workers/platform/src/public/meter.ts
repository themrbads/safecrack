// Owned by workstream: public-api. Limits and usage counters for the public API (ADR 0022).
//
// Why it is built this way (Workers Free: 10 ms CPU, 100k D1 writes a day, 100k DO requests a day):
//   - Calls per minute are counted in the isolate. Free, instant, and a key that spreads over
//     many isolates may get a little more than its limit; that is fine for a speed bump.
//   - Calls per day are exact: the RateLimiter Durable Object hands the isolate a block of
//     BLOCK calls at a time, so a key costs 1 DO request per 30 calls instead of 1 per call.
//   - Usage counters sit in memory and are added to api_usage_daily by one D1 batch at most
//     every FLUSH_EVERY_MS. Adding (not overwriting) means two isolates never lose each other's
//     counts. A flush spends from a daily write budget; when it is gone, counts are dropped (and
//     logged) rather than letting metering eat the database's free writes.
import { TIER_LIMITS, type RouteGroup, type Tier } from "@safecrack/shared/public-api";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { takeLimit } from "../lib/rate-limit";

/** Calls reserved from the daily counter at a time. */
export const BLOCK = 30;
export const FLUSH_EVERY_MS = 5 * 60_000;
/** Usage rows the whole API may write per day (about a fifth of D1's 100k free writes). */
export const USAGE_WRITES_PER_DAY = 20_000;
const MAX_KEYS = 10_000;

export interface Window {
  /** The limit this call ran under, for the RateLimit-Limit header. */
  limit: number;
  remaining: number;
  /** Seconds until this window resets. */
  reset: number;
}

export type Verdict =
  | { ok: true; window: Window }
  | { ok: false; window: Window; retryAfter: number; why: "minute" | "day" };

interface Count {
  start: number;
  count: number;
}
interface Block {
  day: string;
  left: number;
  blockedUntilMs: number;
  retryAfter: number;
  /** Sandbox keys only: calls handed out so far today. */
  used: number;
}
interface Usage {
  keyId: string;
  day: string;
  group: RouteGroup;
  calls: number;
  errors: number;
  throttled: number;
}

export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const secsToMidnight = (ms: number) =>
  Math.max(1, Math.ceil((Date.parse(`${dayOf(ms)}T00:00:00Z`) + 86_400_000 - ms) / 1000));

export class ApiMeter {
  private minute = new Map<string, Count>();
  private blocks = new Map<string, Block>();
  private usage = new Map<string, Usage>();
  private lastFlush = Date.now();
  /** Used by tests to see how many Durable Object reservations an isolate made. */
  reservations = 0;
  /** Write budget already taken from the Durable Object for rows a failed flush put back. */
  private writeCredit = 0;

  /** Per-minute window for `id` ("key_..." or "ip:1.2.3.4"). Counts the call when it is allowed. */
  checkMinute(id: string, limit: number, nowMs = Date.now()): Verdict {
    let w = this.minute.get(id);
    if (!w || nowMs - w.start >= 60_000) {
      if (this.minute.size >= MAX_KEYS) this.evictExpired(nowMs);
      w = { start: nowMs, count: 0 };
      this.minute.set(id, w);
    }
    const reset = Math.max(1, Math.ceil((w.start + 60_000 - nowMs) / 1000));
    if (w.count >= limit) {
      return {
        ok: false,
        why: "minute",
        retryAfter: reset,
        window: { limit, remaining: 0, reset },
      };
    }
    w.count += 1;
    return { ok: true, window: { limit, remaining: limit - w.count, reset } };
  }

  /** Drop finished windows; if every one is still running, drop the oldest tenth. */
  private evictExpired(nowMs: number): void {
    for (const [id, w] of this.minute) if (nowMs - w.start >= 60_000) this.minute.delete(id);
    if (this.minute.size < MAX_KEYS) return;
    let drop = Math.ceil(MAX_KEYS / 10);
    for (const id of this.minute.keys()) {
      if (drop-- <= 0) break;
      this.minute.delete(id); // Maps iterate oldest-first
    }
  }

  /**
   * One call against the key's daily cap. Sandbox keys count here in the isolate (no DO, no D1);
   * the others reserve blocks from the Durable Object.
   */
  async checkDay(
    env: Env,
    /** What the cap is counted for: the developer plus tier, so a developer's keys share one cap. */
    counterId: string,
    tier: Tier,
    nowMs = Date.now(),
  ): Promise<{ ok: true } | { ok: false; retryAfter: number }> {
    const day = dayOf(nowMs);
    const cap = TIER_LIMITS[tier].perDay;
    let b = this.blocks.get(counterId);
    if (!b || b.day !== day) {
      if (this.blocks.size >= MAX_KEYS) this.blocks.clear();
      b = { day, left: 0, blockedUntilMs: 0, retryAfter: 0, used: 0 };
      this.blocks.set(counterId, b);
    }
    if (b.left > 0) {
      b.left -= 1;
      return { ok: true };
    }
    if (b.blockedUntilMs > nowMs)
      return { ok: false, retryAfter: Math.ceil((b.blockedUntilMs - nowMs) / 1000) };
    if (tier === "sandbox") {
      // Isolate-local: hand out the whole day's cap at once, in blocks, from memory.
      const grant = Math.min(BLOCK, cap - b.used);
      if (grant <= 0) return this.block(b, nowMs, secsToMidnight(nowMs));
      b.used += grant;
      b.left = grant - 1;
      return { ok: true };
    }
    this.reservations += 1;
    const r = await takeLimit(env, `apikey:day:${counterId}:${day}`, BLOCK, cap, 86_400);
    if (r.granted <= 0) return this.block(b, nowMs, secsToMidnight(nowMs));
    b.left = r.granted - 1;
    return { ok: true };
  }

  private block(b: Block, nowMs: number, retryAfter: number) {
    b.blockedUntilMs = nowMs + retryAfter * 1000;
    b.retryAfter = retryAfter;
    return { ok: false as const, retryAfter };
  }

  /** Count one finished call. Memory only; the flush writes it. */
  record(keyId: string, group: RouteGroup, status: number, nowMs = Date.now()): void {
    const day = dayOf(nowMs);
    const k = `${keyId}|${day}|${group}`;
    let u = this.usage.get(k);
    if (!u) {
      if (this.usage.size >= MAX_KEYS) return; // cannot happen with 200 keys; never grow without bound
      u = { keyId, day, group, calls: 0, errors: 0, throttled: 0 };
      this.usage.set(k, u);
    }
    u.calls += 1;
    if (status === 429) u.throttled += 1;
    else if (status >= 400) u.errors += 1;
  }

  pending(): number {
    return this.usage.size;
  }

  dueForFlush(nowMs = Date.now()): boolean {
    return this.usage.size > 0 && nowMs - this.lastFlush >= FLUSH_EVERY_MS;
  }

  /**
   * Add this isolate's counters to api_usage_daily with one D1 batch. Returns the rows written.
   * On a D1 error the counters are put back so the next flush retries them.
   */
  async flush(env: Env, nowMs = Date.now()): Promise<number> {
    this.lastFlush = nowMs;
    if (this.usage.size === 0) return 0;
    const taken = [...this.usage.values()];
    this.usage.clear();
    try {
      // Rows from a failed flush were paid for already: use that credit before asking again, so a
      // retry never spends the daily write budget twice for the same counts.
      let paid = this.writeCredit;
      if (paid < taken.length) {
        const grant = await takeLimit(
          env,
          "budget:public-usage-writes",
          taken.length - paid,
          USAGE_WRITES_PER_DAY,
          86_400,
        );
        if (grant.granted < taken.length - paid) {
          log("warn", "public-api usage dropped, daily write budget used up", {
            rows: taken.length,
          });
          this.writeCredit = 0;
          return 0;
        }
        paid += grant.granted;
      }
      this.writeCredit = paid;
      const hour = Math.floor(nowMs / 3_600_000) * 3600;
      const seen = new Set<string>();
      const stmts: D1PreparedStatement[] = [];
      for (const u of taken) {
        stmts.push(
          env.DB.prepare(
            `INSERT INTO api_usage_daily (key_id, day, route_group, calls, errors, throttled)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (key_id, day, route_group) DO UPDATE SET calls = calls + excluded.calls,
               errors = errors + excluded.errors, throttled = throttled + excluded.throttled`,
          ).bind(u.keyId, u.day, u.group, u.calls, u.errors, u.throttled),
        );
        if (!u.keyId.startsWith("key_") || seen.has(u.keyId)) continue;
        seen.add(u.keyId);
        // Rounded to the hour so it changes at most once an hour (D1 bills only changed rows).
        stmts.push(
          env.DB.prepare(
            "UPDATE api_keys SET last_used_at = ?1 WHERE id = ?2 AND (last_used_at IS NULL OR last_used_at < ?1)",
          ).bind(hour, u.keyId),
        );
      }
      await env.DB.batch(stmts);
      this.writeCredit = paid - taken.length;
      return taken.length;
    } catch (err) {
      for (const u of taken) {
        const k = `${u.keyId}|${u.day}|${u.group}`;
        const cur = this.usage.get(k);
        if (cur) {
          cur.calls += u.calls;
          cur.errors += u.errors;
          cur.throttled += u.throttled;
        } else this.usage.set(k, u);
      }
      log("warn", "public-api usage flush failed, will retry", { err: String(err) });
      return 0;
    }
  }

  reset(): void {
    this.minute.clear();
    this.blocks.clear();
    this.usage.clear();
    this.lastFlush = Date.now();
    this.reservations = 0;
    this.writeCredit = 0;
  }
}

/** This isolate's meter. */
export const meter = new ApiMeter();

/** Cron: prune usage rows older than the longest `days` the portal can ask for. */
export const USAGE_KEEP_DAYS = 90;
export async function pruneUsage(env: Env, nowMs = Date.now()): Promise<void> {
  await env.DB.prepare("DELETE FROM api_usage_daily WHERE day < ?")
    .bind(dayOf(nowMs - USAGE_KEEP_DAYS * 86_400_000))
    .run();
}
