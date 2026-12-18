// Owned by workstream: solana-extras. The one mount file for oracle, credentials, bots and
// Solana Pay routes; each router owns its own path prefix and its own flag.
import { Hono } from "hono";
import { botRoutes } from "../bots/routes";
import { credentialRoutes } from "../solana-extras/credential-routes";
import { oracleRoutes } from "../oracle/routes";
import type { AppBindings } from "../lib/env";

export const extras = new Hono<AppBindings>();
extras.route("/", botRoutes);
extras.route("/", credentialRoutes);
extras.route("/", oracleRoutes);
