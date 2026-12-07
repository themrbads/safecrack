// Owned by workstream: embed-portal. GET /api/v1/embed/vault: the widget's data.
// Public, no key, no cookies, aggregates only (src/embed/vault.ts). Behind FEATURE_EMBED.
// Cost: the answer is built once per 5 s per isolate (a few D1 reads), and the widget asks once
// per 10 s while visible, so a busy site costs Worker requests, not D1 reads.
import { cleanHost } from "@safecrack/shared/embed";
import { zEmbedPayload } from "@safecrack/shared/embed-schema";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import { embedOn } from "../embed/flag";
import { EMBED_CACHE_SECS, embedPayload } from "../embed/vault";
import type { AppBindings } from "../lib/env";
import { ApiException, errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit } from "../lib/rate-limit";
import { queryParams } from "../lib/validate";

const originHost = (origin: string): string | null => {
  try {
    return cleanHost(new URL(origin).host);
  } catch {
    return null;
  }
};

export const embed = new Hono<AppBindings>();

/** One widget asks 6 times a minute; 30 leaves room for a few tabs and a page reload. */
export const EMBED_PER_IP_PER_MINUTE = 30;
/** Everyone on one site (its Origin, or the host the loader reports): about 150 viewers a minute. */
export const EMBED_PER_HOST_PER_MINUTE = 900;

const EmbedQuery = z.object({
  vault: z
    .string()
    .regex(/^(current|\d{1,10})$/)
    .default("current")
    .meta({ description: 'A round id, or "current" (the vault open for calls, else the newest)' }),
  host: z.string().max(100).optional().meta({ description: "Hostname of the embedding page" }),
});

// Public data, no cookies and no credentials, so any page may read it.
embed.use("/embed/*", cors({ origin: "*", maxAge: 600 }));
embed.use("/embed/*", async (c, next) => {
  if (!embedOn(c.env)) return errorResponse(c, "not_found", "Route not found");
  await next();
});

describeRoute({
  method: "get",
  path: "/api/v1/embed/vault",
  summary: "The vault widget's data: state, five calls, pot, tickets, crowd split (no wallets)",
  tags: ["embed"],
  query: EmbedQuery,
  response: zEmbedPayload,
});
embed.get("/embed/vault", queryParams(EmbedQuery), async (c) => {
  const { vault, host } = c.req.valid("query");
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  localLimit(`embed:ip:${ip}`, EMBED_PER_IP_PER_MINUTE, 60);
  const origin = c.req.header("origin");
  // A browser's Origin header is the real site; the host parameter is only what the loader says.
  const site = (origin && originHost(origin)) || (cleanHost(host ?? null) ?? "unknown");
  localLimit(`embed:site:${site}`, EMBED_PER_HOST_PER_MINUTE, 60);

  const payload = await embedPayload(c.env, vault);
  if (!payload) throw new ApiException("not_found", "No such vault");
  c.header("cache-control", `public, max-age=${EMBED_CACHE_SECS}, s-maxage=${EMBED_CACHE_SECS}`);
  // The countdown needs the time now, not the time the cached answer was made.
  return c.json({ ...payload, now: Math.floor(Date.now() / 1000) });
});
