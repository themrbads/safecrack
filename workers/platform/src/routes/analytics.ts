// Owned by workstream: analytics-data. Admin analytics (roadmap Project 12, ADR 0037).
//   GET  /api/v1/admin/analytics/{players,retention,funnel,crowd,engagement,ai}   ADMIN_WALLETS
//   POST /api/v1/admin/analytics/rebuild                                           ADMIN_WALLETS
//   POST /api/v1/admin/analytics/eval-runs                                         ADMIN_WALLETS
// Every route answers 404 (the same as a path that doesn't exist) while FEATURE_ANALYTICS is off,
// and for everyone who is not signed in as an admin: the route fails closed and says nothing about
// whether it exists. Everything served is an aggregate; no wallet is ever returned.
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/session";
import { analyticsOn } from "../analytics/flag";
import {
  aiPanel,
  crowdPanel,
  engagementPanel,
  funnelPanel,
  playersPanel,
  RANGES,
  retentionPanel,
} from "../analytics/read";
import { resetAnalytics } from "../analytics/rollup";
import type { AppBindings } from "../lib/env";
import { ApiException, errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit } from "../lib/rate-limit";
import { jsonBody, queryParams } from "../lib/validate";

export const analytics = new Hono<AppBindings>();

const nowSecs = () => Math.floor(Date.now() / 1000);
const ip = (c: Context<AppBindings>) => c.req.header("cf-connecting-ip") ?? "local";
const notFound = (c: Context<AppBindings>) => errorResponse(c, "not_found", "Route not found");

/** Flag on, a live session, and a wallet in ADMIN_WALLETS. Anything else is a plain 404. */
const gate: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!analyticsOn(c.env)) return notFound(c);
  localLimit(`analytics:${ip(c)}`, 120, 60);
  try {
    await requireSession(c, async () => {});
  } catch (err) {
    if (err instanceof ApiException) return notFound(c);
    throw err;
  }
  const admins = new Set((c.env.ADMIN_WALLETS ?? "").split(/[\s,]+/).filter(Boolean));
  const wallet = c.get("wallet");
  if (!wallet || !admins.has(wallet)) return notFound(c);
  await next();
};
analytics.use("/admin/analytics/*", gate);

const Range = z.object({ days: z.enum(["7", "30", "90"]).optional() });
const daysOf = (c: Context<AppBindings>): number =>
  Number((c.req.query("days") as string | undefined) ?? 30);
void RANGES;

const panel = (path: string, summary: string, query?: z.ZodObject) =>
  describeRoute({
    method: "get",
    path: `/api/v1/admin/analytics/${path}`,
    summary,
    tags: ["analytics", "admin"],
    auth: true,
    query,
  });

panel(
  "players",
  "Active players, new vs returning, tickets, modes and vault sizes (aggregates only).",
  Range,
);
analytics.get("/admin/analytics/players", queryParams(Range), async (c) =>
  c.json(await playersPanel(c.env.DB, nowSecs(), daysOf(c))),
);

panel(
  "retention",
  "Retention by first-ticket week (D1, D7, D30) and churn. Cohorts under 5 players are merged.",
);
analytics.get("/admin/analytics/retention", async (c) =>
  c.json(await retentionPanel(c.env.DB, nowSecs())),
);

panel("funnel", "Sign-in to first ticket to repeat play, by sign-in week.");
analytics.get("/admin/analytics/funnel", async (c) =>
  c.json(await funnelPanel(c.env.DB, nowSecs())),
);

panel("crowd", "Crowd sentiment, consensus and majority accuracy by day.", Range);
analytics.get("/admin/analytics/crowd", queryParams(Range), async (c) =>
  c.json(await crowdPanel(c.env.DB, nowSecs(), daysOf(c))),
);

panel("engagement", "Community joins and posts, public posts, tournament entries.", Range);
analytics.get("/admin/analytics/engagement", queryParams(Range), async (c) =>
  c.json(await engagementPanel(c.env.DB, nowSecs(), daysOf(c))),
);

panel(
  "ai",
  "AI health: neurons per bucket against its cap, askers, cache and fallback rates, thumbs, last eval.",
);
analytics.get("/admin/analytics/ai", async (c) => c.json(await aiPanel(c.env.DB, nowSecs())));

describeRoute({
  method: "post",
  path: "/api/v1/admin/analytics/rebuild",
  summary: "Wipe the rollup tables; the next cron ticks rebuild them from the source tables.",
  tags: ["analytics", "admin"],
  auth: true,
});
analytics.post("/admin/analytics/rebuild", async (c) => {
  await resetAnalytics(c.env.DB);
  return c.json({ ok: true });
});

const EvalRun = z.object({
  model: z.string().min(1).max(80),
  cases: z.number().int().min(1).max(10_000),
  passed: z.number().int().min(0).max(10_000),
  groups: z
    .record(
      z.string().max(40),
      z.object({ cases: z.number().int().min(0), passed: z.number().int().min(0) }),
    )
    .refine((g) => Object.keys(g).length <= 20, "too many groups")
    .default({}),
});
describeRoute({
  method: "post",
  path: "/api/v1/admin/analytics/eval-runs",
  summary: "Record the totals of a hand-run AI evaluation (scripts/ai-eval.mjs). Counts only.",
  tags: ["analytics", "admin"],
  auth: true,
  body: EvalRun,
});
analytics.post("/admin/analytics/eval-runs", jsonBody(EvalRun), async (c) => {
  const r = c.req.valid("json");
  if (r.passed > r.cases) throw new ApiException("bad_request", "passed is more than cases");
  await c.env.DB.prepare(
    "INSERT INTO analytics_eval_runs (ran_at, model, cases, passed, groups) VALUES (?1, ?2, ?3, ?4, ?5)",
  )
    .bind(nowSecs(), r.model, r.cases, r.passed, JSON.stringify(r.groups))
    .run();
  return c.json({ ok: true });
});
