// Owned by workstream: platform-core. Mount feature routers on `routes` below.
import { Hono } from "hono";
import type { AppBindings } from "../lib/env";
import { realtimeRoutes } from "./realtime";

export const VERSION = "0.0.0";

export const routes = new Hono<AppBindings>();

routes.get("/health", (c) => c.json({ ok: true, version: VERSION }));

routes.route("/", realtimeRoutes);
