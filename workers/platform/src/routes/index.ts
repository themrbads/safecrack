// Owned by workstream: platform-core. Mount feature routers on `routes` below: one line per
// router, sorted, each router owning its own path prefix (e.g. game.get("/game/state")).
import { Hono } from "hono";
import type { AppBindings } from "../lib/env";
import { describeRoute, openapiDocument } from "../lib/openapi";
import { auth } from "./auth";
import { chatRoutes } from "./chat";
import { communities } from "./communities";
import { extras } from "./extras";
import { game } from "./game";
import { profileRoutes } from "./profiles";
import { publicApi } from "./public";
import { leaderboards } from "./leaderboards";
import { insights } from "./insights";
import { chainRoutes } from "./chain";
import { notificationRoutes } from "./notifications";
import { discussions } from "./discussions";
import { embed } from "./embed";
import { modes } from "./modes";
import { progressionRoutes } from "./progression";
import { realtimeRoutes } from "./realtime";
import { social } from "./social";
import { safety } from "./safety";
import { adminFreshGuard } from "../security/admin-guard";
import { sameOriginWrites, writeBackstop } from "../security/http";
import { security } from "./security";
import { tournaments } from "./tournaments";

export const VERSION = "0.1.0";

export const routes = new Hono<AppBindings>();

describeRoute({ method: "get", path: "/api/v1/health", summary: "Liveness", tags: ["meta"] });
routes.get("/health", (c) => c.json({ ok: true, version: VERSION }));
routes.get("/openapi.json", (c) => c.json(openapiDocument(VERSION)));

// Security and compliance (workstream: security-compliance): CSRF origin check on every write,
// then the admin sign-in freshness and audit guard (flag), then the routes below.
routes.use("*", sameOriginWrites);
routes.use("*", writeBackstop);
routes.use("/admin/*", adminFreshGuard);
routes.route("/", security);
routes.route("/", auth);
routes.route("/", chatRoutes);
routes.route("/", communities);
routes.route("/", game);
// Profiles and player statistics (workstream: profiles-stats).
routes.route("/", profileRoutes);
// Inbox, preferences and Web Push (workstream: notifications).
routes.route("/", notificationRoutes);
// Special vaults (workstream: vault-modes).
routes.route("/", modes);
routes.route("/", leaderboards);
routes.route("/", insights);
routes.route("/", realtimeRoutes);
routes.route("/", safety);
routes.route("/", social);
// XP, levels, streaks, quests, achievements (workstream: progression).
routes.route("/", progressionRoutes);
// Indexer read model + internal endpoints (workstream: indexer).
routes.route("/", chainRoutes);
routes.route("/", discussions);
// Tournaments: schedule, sign-up, standings, prizes (workstream: tournaments; 404 unless FEATURE_TOURNAMENTS=on).
routes.route("/", tournaments);
// The vault widget's public data (workstream: embed-portal).
routes.route("/", embed);
// Public REST API, API keys and developer account (workstream: public-api).
routes.route("/", publicApi);
// Oracle panel, credentials, bots, Solana Pay (workstream: solana-extras).
routes.route("/", extras);
