// Owned by workstream: ai-market-community. Cached AI summaries: market briefs now; community
// digests, trending topics and discussion search join them in the community PR.
// Each route is served only when its flag is exactly "on" (anything else answers 404). Every
// route reads stored rows: a reader never starts a model call (ADR 0026).
import {
  AiFeedbackBody,
  type AiNotesResponse,
  AskSearchBody,
  isMarketAsset,
  MARKET_ASSETS,
  MARKET_DISCLAIMER,
  type MarketBriefResponse,
  type TrendingTopicsResponse,
} from "@safecrack/shared";
import { Hono, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import { latestBriefs, marketOn } from "../aimarket";
import {
  aiNotes,
  askSearch,
  communityAiOn,
  latestDigest,
  latestTopics,
  recordFeedback,
} from "../aicommunity";
import { requireSession } from "../auth/session";
import type { AppBindings } from "../lib/env";
import { errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit } from "../lib/rate-limit";
import { jsonBody, queryParams } from "../lib/validate";

export const aiSummaries = new Hono<AppBindings>();

/** Per IP per minute, per isolate (lib/rate-limit.ts localLimit). The reads are one indexed row. */
const READS_PER_IP_PER_MINUTE = 120;

const marketGate: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!marketOn(c.env)) return errorResponse(c, "not_found", "Route not found");
  localLimit(
    `aimarket:${c.req.header("cf-connecting-ip") ?? "local"}`,
    READS_PER_IP_PER_MINUTE,
    60,
  );
  await next();
};
aiSummaries.use("/market/*", marketGate);
aiSummaries.use("/market/*", cors({ origin: "*", allowMethods: ["GET"] }));

const BriefQuery = z.object({
  asset: z
    .string()
    .optional()
    .refine((v) => v === undefined || isMarketAsset(v), `one of ${MARKET_ASSETS.join(", ")}`),
});
describeRoute({
  method: "get",
  path: "/api/v1/market/brief",
  summary: "Latest SOL and BTC market brief (cached, written once per vault, never forecasts)",
  tags: ["ai"],
  query: BriefQuery,
});
aiSummaries.get("/market/brief", queryParams(BriefQuery), async (c) => {
  const { asset } = c.req.valid("query");
  const briefs = await latestBriefs(c.env, isMarketAsset(asset) ? asset : undefined);
  c.header("cache-control", "public, max-age=60");
  const body: MarketBriefResponse = { briefs, disclaimer: MARKET_DISCLAIMER };
  return c.json(body);
});

// ---- Community digest and trending topics (F7.4.01, 03) ----------------------------------------

const communityGate: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!communityAiOn(c.env)) return errorResponse(c, "not_found", "Route not found");
  localLimit(
    `aicommunity:${c.req.header("cf-connecting-ip") ?? "local"}`,
    READS_PER_IP_PER_MINUTE,
    60,
  );
  await next();
};
aiSummaries.use("/digest/*", communityGate);
aiSummaries.use("/communities/:slug/digest", communityGate);
aiSummaries.use("/digest/*", cors({ origin: "*", allowMethods: ["GET"] }));
aiSummaries.use("/communities/:slug/digest", cors({ origin: "*", allowMethods: ["GET"] }));

const SlugParam = z.object({ slug: z.string().min(1).max(40) });
describeRoute({
  method: "get",
  path: "/api/v1/communities/{slug}/digest",
  summary: "The newest daily digest of a public community (404 for private, archived or unknown)",
  tags: ["ai"],
});
aiSummaries.get("/communities/:slug/digest", async (c) => {
  const slug = SlugParam.safeParse({ slug: c.req.param("slug") });
  // One answer for unknown, private and archived: nothing here confirms a private community exists.
  const row = slug.success
    ? await c.env.DB.prepare(
        `SELECT id FROM communities WHERE slug = ?1 AND visibility = 'public' AND archived_at IS NULL`,
      )
        .bind(slug.data.slug.toLowerCase())
        .first<{ id: string }>()
    : null;
  if (!row) return errorResponse(c, "not_found", "Community not found");
  const digest = await latestDigest(c.env, `community:${row.id}`);
  c.header("cache-control", "public, max-age=300");
  return c.json({ digest });
});

const TrendingQuery = z.object({ scope: z.enum(["public"]).optional() });
describeRoute({
  method: "get",
  path: "/api/v1/digest/trending",
  summary: "Today's trending discussion terms (counted, never written by a model)",
  tags: ["ai"],
  query: TrendingQuery,
});
aiSummaries.get("/digest/trending", queryParams(TrendingQuery), async (c) => {
  const body: TrendingTopicsResponse = await latestTopics(c.env, "public");
  c.header("cache-control", "public, max-age=300");
  return c.json(body);
});

// ---- Search across discussions (F7.4.07) ---------------------------------------------------------

describeRoute({
  method: "post",
  path: "/api/v1/discussions/ask-search",
  summary:
    "Search public discussions by meaning (20 a day per player). Falls back to keyword search.",
  tags: ["ai"],
  auth: true,
  body: AskSearchBody,
});
aiSummaries.post(
  "/discussions/ask-search",
  async (c, next) =>
    communityAiOn(c.env) ? next() : errorResponse(c, "not_found", "Route not found"),
  requireSession,
  jsonBody(AskSearchBody),
  async (c) => {
    const me = c.get("wallet") as string;
    c.header("cache-control", "private, no-store");
    return c.json(await askSearch(c.env, me, c.req.valid("json")));
  },
);

// ---- Moderator helper (F7.4.05, 06) ------------------------------------------------------------

/** Served only while the classifier is on; otherwise the moderator page has nothing to show. */
const modGate: MiddlewareHandler<AppBindings> = async (c, next) =>
  c.env.MODERATION_CLASSIFIER === "ai" ? next() : errorResponse(c, "not_found", "Route not found");

const NotesQuery = z.object({ targets: z.string().max(4_000) });
describeRoute({
  method: "get",
  path: "/api/v1/admin/moderation/ai-notes",
  summary: "Why the AI helper held each of these queue items (moderators only).",
  tags: ["moderation"],
  auth: true,
  query: NotesQuery,
});
aiSummaries.get(
  "/admin/moderation/ai-notes",
  modGate,
  requireSession,
  queryParams(NotesQuery),
  async (c) => {
    const me = c.get("wallet") as string;
    c.header("cache-control", "private, no-store");
    const body: AiNotesResponse = {
      notes: await aiNotes(c.env, me, c.req.valid("query").targets),
    };
    return c.json(body);
  },
);

describeRoute({
  method: "post",
  path: "/api/v1/admin/moderation/ai-feedback",
  summary: "Mark an AI-influenced hold as right or wrong (moderators only).",
  tags: ["moderation"],
  auth: true,
  body: AiFeedbackBody,
});
aiSummaries.post(
  "/admin/moderation/ai-feedback",
  modGate,
  requireSession,
  jsonBody(AiFeedbackBody),
  async (c) => {
    const me = c.get("wallet") as string;
    await recordFeedback(c.env, me, c.req.valid("json"), Math.floor(Date.now() / 1000));
    c.header("cache-control", "private, no-store");
    return c.json({ ok: true });
  },
);
