// Owned by workstream: platform-core. Mount feature routers on `routes` below: one line per
// router, sorted, each router owning its own path prefix (e.g. game.get("/game/state")).
import { Hono } from "hono";
import type { AppBindings } from "../lib/env";
import { describeRoute, openapiDocument } from "../lib/openapi";
import { aiSummaries } from "./aisummaries";
import { assistant } from "./assistant";
import { auth } from "./auth";
import { callMarkets } from "./call-markets";
import { challengeRoutes } from "./challenges";
import { chatRoutes } from "./chat";
import { communities } from "./communities";
import { extras } from "./extras";
import { game } from "./game";
import { healthRoutes } from "./health";
import { profileRoutes } from "./profiles";
import { publicApi } from "./public";
import { webhooks } from "./webhooks";
import { leaderboards } from "./leaderboards";
import { analytics } from "./analytics";
import { insights } from "./insights";
import { chainRoutes } from "./chain";
import { notificationRoutes } from "./notifications";
import { partnerRoutes } from "./partners";
import { discussions } from "./discussions";
import { embed } from "./embed";
import { modes } from "./modes";
import { progressionRoutes } from "./progression";
import { realtimeRoutes } from "./realtime";
import { shareRoutes } from "./share";
import { social } from "./social";
import { safety } from "./safety";
import { communityChallenges } from "./community-challenges";
import { spectate } from "./spectate";
import { teams } from "./teams";
import { adminFreshGuard } from "../security/admin-guard";
import { sameOriginWrites, writeBackstop } from "../security/http";
import { security } from "./security";
import { tournaments } from "./tournaments";

export const VERSION = "0.1.0";

export const routes = new Hono<AppBindings>();

describeRoute({ method: "get", path: "/api/v1/health", summary: "Liveness", tags: ["meta"] });
routes.get("/health", (c) => c.json({ ok: true, version: VERSION }));
routes.get("/openapi.json", (c) => c.json(openapiDocument(VERSION)));

routes.route("/", aiSummaries);
// Security and compliance (workstream: security-compliance): CSRF origin check on every write,
// then the admin sign-in freshness and audit guard (flag), then the routes below.
routes.use("*", sameOriginWrites);
routes.use("*", writeBackstop);
routes.use("/admin/*", adminFreshGuard);
routes.route("/", security);
routes.route("/", assistant);
routes.route("/", auth);
routes.route("/", challengeRoutes);
routes.route("/", chatRoutes);
routes.route("/", communities);
routes.route("/", game);
// Call markets: sponsored relay for pm-AMM trades on a vault's calls (ADR 0038).
routes.route("/", callMarkets);
// Deep health, status page data and the operator view (workstream: observability-reliability).
routes.route("/", healthRoutes);
// Profiles and player statistics (workstream: profiles-stats).
routes.route("/", profileRoutes);
// Inbox, preferences and Web Push (workstream: notifications).
routes.route("/", notificationRoutes);
// Partners: apply, dashboard, public branded page, admin approval (workstream: partners).
routes.route("/", partnerRoutes);
// Special vaults (workstream: vault-modes).
routes.route("/", modes);
routes.route("/", leaderboards);
routes.route("/", insights);
// Admin analytics dashboards (workstream: analytics-data).
routes.route("/", analytics);
routes.route("/", realtimeRoutes);
routes.route("/", safety);
// Public vault snapshot for spectators (workstream: spectator-events).
routes.route("/", spectate);
routes.route("/", communityChallenges);
routes.route("/", social);
// XP, levels, streaks, quests, achievements (workstream: progression).
routes.route("/", progressionRoutes);
// Indexer read model + internal endpoints (workstream: indexer).
routes.route("/", chainRoutes);
// Share previews, Blinks and referrals (workstream: sharing-growth).
routes.route("/", shareRoutes);
routes.route("/", discussions);
// Teams: rosters, invites, team accuracy, matches (workstream: teams).
routes.route("/", teams);
// Tournaments: schedule, sign-up, standings, prizes (workstream: tournaments; 404 unless FEATURE_TOURNAMENTS=on).
routes.route("/", tournaments);
// The vault widget's public data (workstream: embed-portal).
routes.route("/", embed);
// Public REST API, API keys and developer account (workstream: public-api).
routes.route("/", publicApi);
// Webhook endpoints and the event poll (workstream: sdk-webhooks).
routes.route("/", webhooks);
// Oracle panel, credentials, bots, Solana Pay (workstream: solana-extras).
routes.route("/", extras);
