// Owned by workstream: public-api. How a public route answers: JSON, ETag, 304 and cache headers.
import type { Context } from "hono";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import { sha256Hex } from "./keys";
import type { PublicBindings } from "./types";

/** Cap on one response body (bytes of JSON text), so no call can exceed the CPU or memory budget. */
export const MAX_BODY_BYTES = 1_000_000;

export type Freshness =
  /** An open vault or live board: moves every few seconds. */
  | "live"
  /** Changes now and then (profiles, communities, boards). */
  | "warm"
  /** Never changes again (a settled round). */
  | "final"
  /** Per-caller or private. */
  | "none";

const CACHE: Record<Freshness, string> = {
  live: "public, max-age=0, s-maxage=5, stale-while-revalidate=5",
  warm: "public, max-age=30, s-maxage=60",
  final: "public, max-age=3600, s-maxage=86400, immutable",
  none: "private, no-store",
};
/** A call that carried a key is metered and limited per key, so no shared cache may answer it. */
const CACHE_KEYED: Record<Freshness, string> = {
  live: "private, max-age=5",
  warm: "private, max-age=30",
  final: "private, max-age=3600, immutable",
  none: "private, no-store",
};
/** Headers every public answer carries: what the answer depends on, and how it may be cached. */
export function cacheHeaders(c: Context<PublicBindings>, freshness: Freshness) {
  return {
    "cache-control": (c.get("apiKey") ? CACHE_KEYED : CACHE)[freshness],
    vary: "Authorization, X-API-Key",
  };
}

/**
 * Answer 200 with `data` as JSON, or 304 when the caller already holds this exact body.
 * Serializers (src/public/serialize.ts) build `data`; this only sends it.
 */
export async function sendJson(
  c: Context<PublicBindings>,
  data: unknown,
  freshness: Freshness = "warm",
): Promise<Response> {
  const text = JSON.stringify(data);
  if (text.length > MAX_BODY_BYTES) {
    log("error", "public response over cap", { path: c.req.path, bytes: text.length });
    throw new ApiException("internal", "Response too large, use a smaller limit");
  }
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    ...cacheHeaders(c, freshness),
  };
  if (freshness !== "none") {
    const etag = `"${(await sha256Hex(text)).slice(0, 32)}"`;
    headers.etag = etag;
    const sent = c.req.header("if-none-match");
    if (sent && sent.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) {
      return c.body(null, 304, headers);
    }
  }
  return c.body(text, 200, headers);
}
