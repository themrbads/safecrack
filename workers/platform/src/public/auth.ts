// Owned by workstream: public-api. API key authentication, scopes, limits and metering as one
// middleware: `publicRoute({ scope, group })`. Every route under /api/v1/public/* uses it, and
// sdk-webhooks and embed-portal code against its signature.
//
//   pub.get("/vaults", publicRoute({ scope: "vaults:read", group: "vaults", anonymous: true }), ...)
//
// Order: flag (404 when off) -> find the key (Authorization: Bearer, or X-API-Key) -> checksum
// -> hash lookup -> scope (403) -> per-minute limit -> per-day limit -> handler -> RateLimit
// headers and the usage count. Wrong, revoked, rotated-out, suspended and unknown keys all
// answer the same 401, so nobody can use the API to learn which keys exist.
import {
  parseApiKey,
  type PublicScope,
  type RouteGroup,
  TIER_LIMITS,
} from "@safecrack/shared/public-api";
import type { Context, MiddlewareHandler } from "hono";
import { ApiException } from "../lib/errors";
import { publicApiOn } from "./flag";
import { findKey, sha256Hex } from "./keys";
import { type Window, meter } from "./meter";
import type { AuthedKey, PublicBindings } from "./types";

export interface PublicRouteOptions {
  /** The scope the key needs. `null`: any valid key (or anonymous, when allowed). */
  scope: PublicScope | null;
  group: RouteGroup;
  /** Small read-only subset: callers without a key are allowed, at the anonymous per-IP limit. */
  anonymous?: boolean;
}

type Ctx = Context<PublicBindings>;

/**
 * The caller's address for limits. An IPv6 customer owns a whole /64, so counting single
 * addresses would let one person rotate through billions of them: key those by the /64.
 */
export function ipKey(raw: string): string {
  if (!raw.includes(":")) return raw;
  const [head = "", tail] = raw.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups =
    tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}
const ip = (c: Ctx) => ipKey(c.req.header("cf-connecting-ip") ?? "local");
const AUTH_FAILS_PER_MINUTE = 30;
/** Query parameters that look like someone put a secret in the URL, where proxies would log it. */
const SECRET_PARAMS = ["api_key", "apikey", "access_token"];

export function limitHeaders(w: Window): Record<string, string> {
  return {
    "ratelimit-limit": String(w.limit),
    "ratelimit-remaining": String(w.remaining),
    "ratelimit-reset": String(w.reset),
  };
}

const unauthorized = (message: string) =>
  new ApiException("unauthorized", message, undefined, {
    "www-authenticate": 'Bearer realm="safecrack-public-api"',
  });

/** The key the caller sent, or null. Authorization wins when both headers are present. */
function sentKey(c: Ctx): string | null {
  const auth = c.req.header("authorization");
  if (auth) {
    const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    return m?.[1] ?? "";
  }
  return c.req.header("x-api-key")?.trim() || null;
}

/** Throttle bad guesses per IP; the 31st wrong key in a minute reads 429, not 401. */
function failAuth(c: Ctx, message: string): never {
  const v = meter.checkMinute(`authfail:${ip(c)}`, AUTH_FAILS_PER_MINUTE);
  if (!v.ok) {
    throw new ApiException(
      "rate_limited",
      "Too many invalid API keys, slow down",
      { retryAfter: v.retryAfter },
      { "retry-after": String(v.retryAfter) },
    );
  }
  throw unauthorized(message);
}

/**
 * Resolve the caller. Sets `apiKey` and `sandbox` on the context and returns the limit window.
 * Exported as `apiKeyAuth(scope)` for routes that want only the auth step.
 */
async function authenticate(
  c: Ctx,
  o: PublicRouteOptions,
): Promise<{ key?: AuthedKey; window: Window }> {
  for (const p of SECRET_PARAMS) {
    if (c.req.query(p) !== undefined) {
      throw new ApiException(
        "bad_request",
        "Send the API key in the Authorization header, never in the URL",
      );
    }
  }
  const sent = sentKey(c);
  if (sent === null) {
    if (!o.anonymous) {
      throw unauthorized("Send your API key as Authorization: Bearer sk_...");
    }
    const lim = TIER_LIMITS.anonymous;
    const v = meter.checkMinute(`ip:${ip(c)}`, lim.perMinute);
    if (!v.ok) throw throttled(v.window, v.retryAfter);
    return { window: v.window };
  }
  if (!parseApiKey(sent)) return failAuth(c, "Invalid API key");
  const key = await findKey(c.env, await sha256Hex(sent));
  if (!key) return failAuth(c, "Invalid API key");
  c.set("apiKey", key);
  c.set("sandbox", key.kind === "test");
  if (o.scope && !key.scopes.includes(o.scope)) {
    meter.record(key.id, o.group, 403);
    throw new ApiException("forbidden", `This key does not have the ${o.scope} scope`, {
      scope: o.scope,
    });
  }
  const lim = TIER_LIMITS[key.tier];
  const v = meter.checkMinute(key.id, lim.perMinute);
  if (!v.ok) {
    meter.record(key.id, o.group, 429);
    throw throttled(v.window, v.retryAfter);
  }
  const day = await meter.checkDay(c.env, `${key.developer}:${key.tier}`, key.tier);
  if (!day.ok) {
    meter.record(key.id, o.group, 429);
    throw throttled(
      { limit: lim.perDay, remaining: 0, reset: day.retryAfter },
      day.retryAfter,
      "daily",
    );
  }
  return { key, window: v.window };
}

function throttled(
  w: Window,
  retryAfter: number,
  which: "minute" | "daily" = "minute",
): ApiException {
  return new ApiException(
    "rate_limited",
    which === "daily" ? "Daily call limit reached for this key" : "Too many calls this minute",
    { retryAfter, limit: w.limit },
    {
      "retry-after": String(retryAfter),
      ...limitHeaders({ ...w, remaining: 0, reset: retryAfter }),
    },
  );
}

export function publicRoute(o: PublicRouteOptions): MiddlewareHandler<PublicBindings> {
  return async (c, next) => {
    if (!publicApiOn(c.env)) throw new ApiException("not_found", "Route not found");
    c.set("routeGroup", o.group);
    const { key, window } = await authenticate(c, o);
    await next();
    for (const [k, v] of Object.entries(limitHeaders(window))) c.header(k, v);
    if (key) meter.record(key.id, o.group, c.res.status);
    if (meter.dueForFlush()) {
      try {
        c.executionCtx.waitUntil(meter.flush(c.env));
      } catch {
        // no execution context (unit tests that call app.request): the next call flushes
      }
    }
  };
}

/** Just the auth step with a required scope, for routes that apply their own limits. */
export const apiKeyAuth = (scope: PublicScope | null, group: RouteGroup = "meta") =>
  publicRoute({ scope, group });
