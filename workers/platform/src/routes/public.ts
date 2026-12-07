// Owned by workstream: public-api. The public REST API (/api/v1/public/*) and the developer
// account routes (/api/v1/developer/*). Both answer 404 until FEATURE_PUBLIC_API is "on".
//
// Add a route like this (sdk-webhooks and embed-portal read this to see how):
//   describePublic({ path: "/vaults", scope: "vaults:read", anonymous: true, ... });
//   pub.get("/vaults", publicRoute({ scope: "vaults:read", group: "vaults", anonymous: true }),
//     queryParams(Q), async (c) => sendJson(c, serialized, "live"));
import { zPublicHealth } from "@safecrack/shared/public-api";
import { Hono } from "hono";
import { cors } from "hono/cors";
import type { z } from "zod";
import { errorResponse } from "../lib/errors";
import { describeRoute, openapiDocument } from "../lib/openapi";
import { publicRoute } from "../public/auth";
import { developer } from "../public/developer";
import { publicApiOn } from "../public/flag";
import { sendJson } from "../public/respond";
import type { PublicBindings } from "../public/types";
import { VERSION } from "./index";

export const pub = new Hono<PublicBindings>();
export const publicApi = new Hono<PublicBindings>();

/** Describe a public route (OpenAPI tag `public`). `example` is required: embed-portal shows it. */
export function describePublic(doc: {
  path: string;
  summary: string;
  description?: string;
  scope: Parameters<typeof publicRoute>[0]["scope"];
  anonymous?: boolean;
  query?: z.ZodObject;
  response: z.ZodType;
  example: unknown;
}): void {
  describeRoute({
    method: "get",
    path: `/api/v1/public${doc.path}`,
    summary: doc.summary,
    description: doc.description,
    tags: ["public"],
    query: doc.query,
    response: doc.response,
    example: doc.example,
    publicApi: { scope: doc.scope, anonymous: doc.anonymous },
  });
}

// Browsers may call the API with a key: allow the headers a key travels in and expose the
// limit headers. Wildcard origin is safe because the API has no cookies: a key is only ever sent
// by code that holds it.
pub.use(
  "/public/*",
  cors({
    origin: "*",
    allowMethods: ["GET", "HEAD", "OPTIONS"],
    allowHeaders: ["authorization", "x-api-key", "if-none-match", "content-type"],
    exposeHeaders: [
      "etag",
      "ratelimit-limit",
      "ratelimit-remaining",
      "ratelimit-reset",
      "retry-after",
      "x-request-id",
      "x-next-cursor",
    ],
    maxAge: 86_400,
  }),
);
// Off means 404 for every path under /public, including ones that do not exist yet.
pub.use("/public/*", async (c, next) => {
  if (!publicApiOn(c.env)) return errorResponse(c, "not_found", "Route not found");
  await next();
});

describePublic({
  path: "/health",
  summary: "Is the API up, and which limits does your key run under",
  description:
    "Works with or without a key. Use it to test a key: the answer names its tier and echoes its display prefix.",
  scope: null,
  anonymous: true,
  response: zPublicHealth,
  example: { ok: true, version: "0.1.0", tier: "free", key: "sk_live_xxxxxxxx" },
});
pub.get("/public/health", publicRoute({ scope: null, group: "meta", anonymous: true }), (c) => {
  const key = c.get("apiKey");
  return sendJson(
    c,
    zPublicHealth.parse({
      ok: true,
      version: VERSION,
      tier: key?.tier ?? "anonymous",
      key: key?.prefix ?? null,
    }),
    "none",
  );
});

// The OpenAPI document of the public API: the same builder as /api/v1/openapi.json, filtered to
// the `public` and `developer` tags. Cheap and cacheable, so it needs no key.
let openapiCache: { text: string; etag: string } | undefined;
pub.get("/public/openapi.json", async (c) => {
  if (!openapiCache) {
    const text = JSON.stringify(
      openapiDocument(VERSION, {
        tags: ["public", "developer"],
        title: "Safecrack public API",
        description:
          "Read Safecrack vaults, results, crowd data, profiles, boards, tournaments, communities and settlement proofs with an API key. Send it as Authorization: Bearer sk_live_... . sk_test_ keys answer the same routes from fixed sample data.",
      }),
    );
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    openapiCache = {
      text,
      etag: `"${[...new Uint8Array(digest).slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("")}"`,
    };
  }
  const headers = { etag: openapiCache.etag, "cache-control": "public, max-age=300" };
  if (c.req.header("if-none-match") === openapiCache.etag) return c.body(null, 304, headers);
  return c.body(openapiCache.text, 200, {
    ...headers,
    "content-type": "application/json; charset=utf-8",
  });
});

publicApi.route("/", developer);
publicApi.route("/", pub);
