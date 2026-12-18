// Owned by workstream: solana-extras. GET /api/v1/oracle/status and /oracle/history.
// Behind FEATURE_ORACLE_PANEL: every route answers 404 until it is "on". Both read D1 only.
import { Hono, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import type { AppBindings } from "../lib/env";
import { errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit } from "../lib/rate-limit";
import { queryParams } from "../lib/validate";
import { oraclePanelOn } from "../solana-extras/flags";
import { ORACLE_FEEDS } from "./feeds";
import { HISTORY_MAX_POINTS, HISTORY_MAX_SECS, oracleStatus, priceHistory } from "./status";
import { loadHealth } from "./store";

export const oracleRoutes = new Hono<AppBindings>();

/** Per IP per minute (per isolate; see lib/rate-limit.ts localLimit). */
const READS_PER_IP_PER_MINUTE = 120;
const nowSecs = () => Math.floor(Date.now() / 1000);

const gate: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!oraclePanelOn(c.env)) return errorResponse(c, "not_found", "Route not found");
  localLimit(`oracle:${c.req.header("cf-connecting-ip") ?? "local"}`, READS_PER_IP_PER_MINUTE, 60);
  await next();
};
oracleRoutes.use("/oracle/*", gate);
oracleRoutes.use("/oracle/*", cors({ origin: "*", allowMethods: ["GET"] }));

describeRoute({
  method: "get",
  path: "/api/v1/oracle/status",
  summary:
    "Latest SOL/USD and BTC/USD price from the Pyth accounts the program reads: confidence, publish time, age and a fresh | stale | missing verdict",
  tags: ["oracle"],
});
oracleRoutes.get("/oracle/status", async (c) => {
  c.header("cache-control", "public, max-age=15");
  return c.json(oracleStatus(await loadHealth(c.env.DB), nowSecs()));
});

const HistoryQuery = z.object({
  feed: z.coerce
    .number()
    .int()
    .min(0)
    .max(ORACLE_FEEDS.length - 1)
    .default(0),
  from: z.coerce.number().int().min(0).optional(),
  to: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(HISTORY_MAX_POINTS).default(100),
});
describeRoute({
  method: "get",
  path: "/api/v1/oracle/history",
  summary: "Vault start and end prices for one feed in a window (at most 7 days, 200 points)",
  tags: ["oracle"],
  query: HistoryQuery,
});
oracleRoutes.get("/oracle/history", queryParams(HistoryQuery), async (c) => {
  const q = c.req.valid("query");
  const now = nowSecs();
  const to = Math.min(q.to ?? now, now + 3_600);
  const from = Math.max(q.from ?? to - HISTORY_MAX_SECS, to - HISTORY_MAX_SECS);
  c.header("cache-control", "public, max-age=60");
  return c.json({
    feed: q.feed,
    symbol: ORACLE_FEEDS[q.feed]?.symbol,
    from,
    to,
    points: await priceHistory(c.env.DB, q.feed, from, to, q.limit),
  });
});
