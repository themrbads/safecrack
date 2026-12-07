// Owned by workstream: spectator-events. The public vault snapshot for /watch/:target.
// Behind FEATURE_SPECTATOR: off answers 404. No session is needed; nothing here writes.
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import type { AppBindings } from "../lib/env";
import { errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit } from "../lib/rate-limit";
import { cachedSnapshot, validTarget } from "../spectate/snapshot";

export const spectate = new Hono<AppBindings>();

/** Per IP per minute, per isolate (a cheap speed bump; the snapshot itself is cached). */
const READS_PER_IP_PER_MINUTE = 120;
const ip = (c: Context<AppBindings>) => c.req.header("cf-connecting-ip") ?? "local";

const gate: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (c.env.FEATURE_SPECTATOR !== "on") return errorResponse(c, "not_found", "Route not found");
  localLimit(`spectate:${ip(c)}`, READS_PER_IP_PER_MINUTE, 60);
  await next();
};
spectate.use("/spectate/*", gate);
spectate.use("/spectate/*", cors({ origin: "*", allowMethods: ["GET"] }));

describeRoute({
  method: "get",
  path: "/api/v1/spectate/{target}",
  summary:
    "Public snapshot of a vault (round address, or pool address for its newest round): pot, players, crowd lean once enough tickets are in, reveals. Counts only, no wallets",
  tags: ["spectate"],
});
spectate.get("/spectate/:target", async (c) => {
  const target = c.req.param("target");
  if (!validTarget(target)) return errorResponse(c, "not_found", "Vault not found");
  const snap = await cachedSnapshot(c.env, target);
  if (!snap) return errorResponse(c, "not_found", "Vault not found");
  c.header("cache-control", "public, max-age=20");
  return c.json(snap);
});
