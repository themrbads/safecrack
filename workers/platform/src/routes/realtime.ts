// Owned by workstream: realtime. Live vault socket, snapshot (polling fallback) and event intake.
import { Hono } from "hono";
import type { AppBindings } from "../lib/env";
import { errorResponse } from "../lib/errors";
import { isLivePool, publishVaultEvent, vaultRoom } from "../realtime";
import { demoPage } from "../realtime/demo";
import type { RealtimeEnv } from "../realtime/vault-room";

export const realtimeRoutes = new Hono<AppBindings>();

/** Seconds the edge cache keeps a snapshot, so polling clients rarely reach the room. */
const SNAPSHOT_CACHE_SECS = 5;

function forward(raw: Request, pool: string, path: string): Request {
  const req = new Request(`https://vault-room/${path}`, raw);
  req.headers.set("x-vault-pool", pool);
  return req;
}

realtimeRoutes.get("/vaults/:pool/live", (c) => {
  const pool = c.req.param("pool");
  if (!isLivePool(c.env, pool)) return errorResponse(c, "not_found", "Unknown vault");
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
    return errorResponse(c, "bad_request", "Expected a WebSocket upgrade");
  }
  return vaultRoom(c.env, pool).fetch(forward(c.req.raw, pool, "live"));
});

realtimeRoutes.get("/vaults/:pool/snapshot", async (c) => {
  const pool = c.req.param("pool");
  if (!isLivePool(c.env, pool)) return errorResponse(c, "not_found", "Unknown vault");
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const key = new Request(new URL(`/api/v1/vaults/${pool}/snapshot`, c.req.url).toString());
  const hit = await cache?.match(key);
  if (hit) return hit;
  const res = await vaultRoom(c.env, pool).fetch(forward(new Request(key), pool, "snapshot"));
  const out = new Response(res.body, res);
  out.headers.set("cache-control", `public, max-age=${SNAPSHOT_CACHE_SECS}`);
  out.headers.set("access-control-allow-origin", "*");
  if (res.ok && cache) c.executionCtx.waitUntil(cache.put(key, out.clone()));
  return out;
});

/**
 * Event intake for publishers outside this Worker (the legacy Railway relay, local demos).
 * Off unless the REALTIME_PUBLISH_TOKEN secret is set. In-Worker code calls publishVaultEvent.
 */
realtimeRoutes.post("/vaults/:pool/event", async (c) => {
  const token = (c.env as RealtimeEnv).REALTIME_PUBLISH_TOKEN;
  if (!token) return errorResponse(c, "not_found", "Route not found");
  const given = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(token);
  if (a.length !== b.length || !crypto.subtle.timingSafeEqual(a, b)) {
    return errorResponse(c, "unauthorized", "Bad publish token");
  }
  const pool = c.req.param("pool");
  if (!isLivePool(c.env, pool)) return errorResponse(c, "not_found", "Unknown vault");
  const event = await c.req.json().catch(() => null);
  const data = (event as { data?: { pool?: string } } | null)?.data;
  if (data?.pool !== pool)
    return errorResponse(c, "bad_request", "Event pool does not match the URL");
  const result = await publishVaultEvent(c.env, event);
  if (!result.ok && result.reason !== "duplicate")
    return errorResponse(c, "bad_request", result.reason ?? "Rejected");
  return c.json(result);
});

/** Local demo page (two tabs side by side). Only when the REALTIME_DEMO var is "1". */
realtimeRoutes.get("/vaults/:pool/demo", (c) => {
  const pool = c.req.param("pool");
  if (
    (c.env as RealtimeEnv & { REALTIME_DEMO?: string }).REALTIME_DEMO !== "1" ||
    !isLivePool(c.env, pool)
  ) {
    return errorResponse(c, "not_found", "Route not found");
  }
  return c.html(demoPage(pool));
});
