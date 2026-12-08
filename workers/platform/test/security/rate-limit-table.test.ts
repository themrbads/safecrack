// Rate-limit table: every write route (POST, PUT, PATCH, DELETE) is listed with how it is limited.
// The test fails for a write route that is not in the table, for a table row whose route is gone,
// and when a route's source file has no limiter call at all for a row that says it has one.
import { describe, expect, it } from "vitest";
import { WRITE_BACKSTOP_PER_MINUTE } from "../../src/security/http";
import { resetLocalLimits } from "../../src/lib/rate-limit";
import { callWith } from "./helpers";
import { inventory, WRITES } from "./route-inventory";

const sources = import.meta.glob("../../src/routes/*.ts", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/**
 * "limit": the handler or its helper calls rateLimit/localLimit/spendBudget (exact numbers live
 * next to the route). "backstop": no limit of its own; the per-session write backstop in
 * security/http.ts caps it at 120 writes a minute when FEATURE_ABUSE_RULES is on. "admin":
 * staff only (ADMIN_WALLETS or moderator), also under the backstop and the audit row.
 * "secret": checked secret, server to server.
 */
type Kind = "limit" | "backstop" | "admin" | "secret";
const TABLE: Record<string, { kind: Kind; note: string }> = {
  "DELETE /developer/keys/:id": {
    kind: "backstop",
    note: "signed-in write; only the write backstop is certain (the module may add its own limit)",
  },
  "POST /communities/:slug/tournaments": {
    kind: "backstop",
    note: "signed-in write; only the write backstop is certain (the module may add its own limit)",
  },
  "POST /credentials/claim": {
    kind: "backstop",
    note: "signed-in write; only the write backstop is certain (the module may add its own limit)",
  },
  "POST /developer/keys": {
    kind: "backstop",
    note: "signed-in write; only the write backstop is certain (the module may add its own limit)",
  },
  "POST /developer/keys/:id/rotate": {
    kind: "backstop",
    note: "signed-in write; only the write backstop is certain (the module may add its own limit)",
  },
  "POST /developer/register": {
    kind: "backstop",
    note: "signed-in write; only the write backstop is certain (the module may add its own limit)",
  },
  "POST /tournaments/:id/announce": {
    kind: "backstop",
    note: "signed-in write; only the write backstop is certain (the module may add its own limit)",
  },
  "POST /tournaments/:id/claim": {
    kind: "backstop",
    note: "signed-in write; only the write backstop is certain (the module may add its own limit)",
  },
  "POST /tournaments/:id/invite": {
    kind: "backstop",
    note: "signed-in write; only the write backstop is certain (the module may add its own limit)",
  },
  "POST /tournaments/:id/register": {
    kind: "backstop",
    note: "signed-in write; only the write backstop is certain (the module may add its own limit)",
  },
  "POST /developer/admin/keys/:id/tier": { kind: "admin", note: "admin only; backstop applies" },
  "POST /bots/discord": {
    kind: "secret",
    note: "bot webhook: signature or secret checked before any work (off while its flag is off)",
  },
  "POST /bots/telegram": {
    kind: "secret",
    note: "bot webhook: signature or secret checked before any work (off while its flag is off)",
  },
  "POST /internal/tournaments": {
    kind: "secret",
    note: "INDEXER_ADMIN_SECRET bearer; never reachable without it",
  },
  "POST /internal/tournaments/:id/chain": {
    kind: "secret",
    note: "INDEXER_ADMIN_SECRET bearer; never reachable without it",
  },
  "POST /internal/tournaments/:id/held": {
    kind: "secret",
    note: "INDEXER_ADMIN_SECRET bearer; never reachable without it",
  },
  "POST /internal/tournaments/:id/result": {
    kind: "secret",
    note: "INDEXER_ADMIN_SECRET bearer; never reachable without it",
  },
  "DELETE /admin/moderation/moderators/:wallet": {
    kind: "admin",
    note: "ADMIN_WALLETS or moderator session; backstop and audit row",
  },
  "DELETE /blocks/:wallet": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "DELETE /bookmarks/:postId": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "DELETE /chat/rooms/:roomId/messages/:seq": {
    kind: "limit",
    note: "rateLimit or localLimit in the handler",
  },
  "DELETE /communities/:slug/archive": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "DELETE /communities/:slug/bans/:wallet": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "DELETE /communities/:slug/events/:id": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "DELETE /communities/:slug/events/:id/rsvp": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "DELETE /communities/:slug/invites/:code": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "DELETE /communities/:slug/transfer": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "DELETE /follows/:target": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "DELETE /me/sessions/:id": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "DELETE /mutes/:target": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "DELETE /posts/:id": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "DELETE /posts/:id/reaction": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "DELETE /posts/:id/repost": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "DELETE /push/subscription": { kind: "limit", note: "writeLimit in notifications.ts" },
  "PATCH /communities/:slug": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "PATCH /communities/:slug/me": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "PATCH /posts/:id": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /admin/abuse/holds/:id": {
    kind: "admin",
    note: "ADMIN_WALLETS or moderator session; backstop and audit row",
  },
  "POST /admin/leaderboards/flags/:id": {
    kind: "admin",
    note: "ADMIN_WALLETS or moderator session; backstop and audit row",
  },
  "POST /admin/moderation/appeals/:id/decide": {
    kind: "admin",
    note: "ADMIN_WALLETS or moderator session; backstop and audit row",
  },
  "POST /admin/moderation/remove": {
    kind: "admin",
    note: "ADMIN_WALLETS or moderator session; backstop and audit row",
  },
  "POST /admin/moderation/sanctions": {
    kind: "admin",
    note: "ADMIN_WALLETS or moderator session; backstop and audit row",
  },
  "POST /admin/moderation/sanctions/:id/lift": {
    kind: "admin",
    note: "ADMIN_WALLETS or moderator session; backstop and audit row",
  },
  "POST /admin/moderation/targets/:kind/:id/resolve": {
    kind: "admin",
    note: "ADMIN_WALLETS or moderator session; backstop and audit row",
  },
  "POST /admin/moderation/undo/:logId": {
    kind: "admin",
    note: "ADMIN_WALLETS or moderator session; backstop and audit row",
  },
  "POST /admin/modes": {
    kind: "admin",
    note: "ADMIN_WALLETS or moderator session; backstop and audit row",
  },
  "POST /admin/modes/:id/status": {
    kind: "admin",
    note: "ADMIN_WALLETS or moderator session; backstop and audit row",
  },
  "POST /appeals": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /auth/logout": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /auth/nonce": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /auth/verify": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "POST /blocks/:wallet": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "POST /chat/dm": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "POST /chat/dm/request": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "POST /chat/groups": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "POST /chat/groups/:id/accept": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "POST /chat/groups/:id/decline": {
    kind: "limit",
    note: "rateLimit or localLimit in the handler",
  },
  "POST /chat/groups/:id/invite": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "POST /chat/groups/:id/leave": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "POST /chat/groups/:id/members/:member/remove": {
    kind: "limit",
    note: "rateLimit or localLimit in the handler",
  },
  "POST /chat/groups/:id/members/:member/role": {
    kind: "limit",
    note: "rateLimit or localLimit in the handler",
  },
  "POST /chat/groups/:id/transfer/:member": {
    kind: "limit",
    note: "rateLimit or localLimit in the handler",
  },
  "POST /chat/requests/:roomId/accept": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /chat/requests/:roomId/decline": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /chat/rooms/:roomId/announce": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /chat/rooms/:roomId/messages/:seq/block": {
    kind: "limit",
    note: "rateLimit or localLimit in the handler",
  },
  "POST /chat/rooms/:roomId/read": {
    kind: "limit",
    note: "rateLimit or localLimit in the handler",
  },
  "POST /communities": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /communities/:slug/announcements": {
    kind: "limit",
    note: "rateLimit or localLimit in the handler",
  },
  "POST /communities/:slug/archive": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /communities/:slug/bans": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /communities/:slug/events": {
    kind: "limit",
    note: "rateLimit or localLimit in the handler",
  },
  "POST /communities/:slug/invites": {
    kind: "limit",
    note: "rateLimit or localLimit in the handler",
  },
  "POST /communities/:slug/invites/direct": {
    kind: "limit",
    note: "rateLimit or localLimit in the handler",
  },
  "POST /communities/:slug/join": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "POST /communities/:slug/leave": {
    kind: "limit",
    note: "rateLimit or localLimit in the handler",
  },
  "POST /communities/:slug/requests": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /communities/:slug/roles": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /communities/:slug/rules/accept": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /communities/:slug/transfer": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /communities/:slug/transfer/accept": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /csp-report": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "POST /follows/:target": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /follows/requests/:id/accept": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /follows/requests/:id/decline": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /game/calls/relay": {
    kind: "limit",
    note: "per wallet and per IP rateLimit plus the relay budget (see call-markets.ts)",
  },
  "POST /game/faucet": {
    kind: "limit",
    note: "exact limiter in the route or runFaucet (see game.ts, faucet.ts)",
  },
  "POST /game/feedback": {
    kind: "limit",
    note: "exact limiter in the route or runFaucet (see game.ts, faucet.ts)",
  },
  "POST /game/prepare": {
    kind: "limit",
    note: "exact limiter in the route or runFaucet (see game.ts, faucet.ts)",
  },
  "POST /game/relay": {
    kind: "limit",
    note: "exact limiter in the route or runFaucet (see game.ts, faucet.ts)",
  },
  "POST /internal/helius": { kind: "secret", note: "checked secret, server to server" },
  "POST /internal/indexer/cursor": { kind: "secret", note: "checked secret, server to server" },
  "POST /internal/indexer/ingest": { kind: "secret", note: "checked secret, server to server" },
  "POST /internal/indexer/reconcile": { kind: "secret", note: "checked secret, server to server" },
  "POST /internal/indexer/reset": { kind: "secret", note: "checked secret, server to server" },
  "POST /internal/indexer/step": { kind: "secret", note: "checked secret, server to server" },
  "POST /internal/indexer/verify": { kind: "secret", note: "checked secret, server to server" },
  "POST /internal/profiles/rebuild": { kind: "secret", note: "checked secret, server to server" },
  "POST /internal/profiles/step": { kind: "secret", note: "checked secret, server to server" },
  "POST /internal/progression/events": { kind: "secret", note: "checked secret, server to server" },
  "POST /internal/progression/rebuild": {
    kind: "secret",
    note: "checked secret, server to server",
  },
  "POST /leaderboards/flags/:id/appeal": {
    kind: "limit",
    note: "rateLimit or localLimit in the handler",
  },
  "POST /legal/accept": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "POST /me/sessions/sign-out-all": {
    kind: "limit",
    note: "rateLimit or localLimit in the handler",
  },
  "POST /media": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /mutes/:target": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "POST /notifications/pause": { kind: "limit", note: "writeLimit in notifications.ts" },
  "POST /notifications/read": { kind: "limit", note: "writeLimit in notifications.ts" },
  "POST /notifications/test": { kind: "limit", note: "writeLimit in notifications.ts" },
  "POST /play-limits/cool-off": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "POST /posts": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /posts/:id/repost": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /push/subscription": { kind: "limit", note: "writeLimit in notifications.ts" },
  "POST /quests/:id/claim": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "POST /reports": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /safety/guidelines": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "POST /vaults/:pool/event": { kind: "secret", note: "checked secret, server to server" },
  "PUT /admin/moderation/moderators/:wallet": {
    kind: "admin",
    note: "ADMIN_WALLETS or moderator session; backstop and audit row",
  },
  "PUT /bookmarks/:postId": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "PUT /chat/settings": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "PUT /communities/:slug/events/:id/rsvp": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "PUT /communities/:slug/rules": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "PUT /communities/interests": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "PUT /follows/:target/bell": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "PUT /me/privacy": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "PUT /notifications/prefs": { kind: "limit", note: "writeLimit in notifications.ts" },
  "PUT /notifications/subjects": { kind: "limit", note: "writeLimit in notifications.ts" },
  "PUT /play-limits/me": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "PUT /posts/:id/reaction": {
    kind: "backstop",
    note: "per-session write backstop (FEATURE_ABUSE_RULES); content routes also pass canPostIn",
  },
  "PUT /profiles/me": { kind: "limit", note: "rateLimit or localLimit in the handler" },
  "DELETE /developer/webhooks/:id": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "DELETE /p/:slug/follow": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "DELETE /teams/:slug/invites/:id": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "PATCH /developer/webhooks/:id": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "PATCH /teams/:slug": {
    kind: "limit",
    note: "rateLimit in teams.ts",
  },
  "POST /actions/vault/:roundId": {
    kind: "limit",
    note: "rateLimit per address and per account in share/actions.ts (own Blink budget)",
  },
  "POST /admin/analytics/eval-runs": {
    kind: "admin",
    note: "staff only (ADMIN_WALLETS or moderator), under the write backstop",
  },
  "POST /admin/analytics/rebuild": {
    kind: "admin",
    note: "staff only (ADMIN_WALLETS or moderator), under the write backstop",
  },
  "POST /admin/moderation/ai-feedback": {
    kind: "admin",
    note: "staff only (ADMIN_WALLETS or moderator), under the write backstop",
  },
  "POST /admin/ops/dead-letters/:id/resolve": {
    kind: "admin",
    note: "staff only (ADMIN_WALLETS or moderator), under the write backstop",
  },
  "POST /admin/partners/:slug/decision": {
    kind: "admin",
    note: "staff only (ADMIN_WALLETS or moderator), under the write backstop",
  },
  "POST /admin/partners/announcements/:id/decision": {
    kind: "admin",
    note: "staff only (ADMIN_WALLETS or moderator), under the write backstop",
  },
  "POST /admin/partners/campaigns/:id/decision": {
    kind: "admin",
    note: "staff only (ADMIN_WALLETS or moderator), under the write backstop",
  },
  "POST /assistant/ask": {
    kind: "limit",
    note: "localLimit in assistant.ts",
  },
  "POST /challenges": {
    kind: "limit",
    note: "rateLimit in challenges.ts",
  },
  "POST /challenges/:id/cancel": {
    kind: "limit",
    note: "rateLimit in challenges.ts",
  },
  "POST /challenges/:id/decline": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "POST /challenges/:id/refresh": {
    kind: "limit",
    note: "rateLimit in challenges.ts",
  },
  "POST /challenges/:id/rematch": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "POST /challenges/:id/settle": {
    kind: "limit",
    note: "rateLimit in challenges.ts",
  },
  "POST /challenges/tx/prepare": {
    kind: "limit",
    note: "checkLimits in challenges.ts",
  },
  "POST /challenges/tx/relay": {
    kind: "limit",
    note: "rateLimit in challenges.ts",
  },
  "POST /community-challenges": {
    kind: "limit",
    note: "rateLimit in community-challenges.ts",
  },
  "POST /community-challenges/:id/accept": {
    kind: "limit",
    note: "rateLimit in community-challenges.ts",
  },
  "POST /community-challenges/:id/cancel": {
    kind: "limit",
    note: "rateLimit in community-challenges.ts",
  },
  "POST /community-challenges/:id/decline": {
    kind: "limit",
    note: "rateLimit in community-challenges.ts",
  },
  "POST /community-challenges/:id/join": {
    kind: "limit",
    note: "rateLimit in community-challenges.ts",
  },
  "POST /developer/webhooks": {
    kind: "limit",
    note: "rateLimit in webhooks.ts",
  },
  "POST /developer/webhooks/:id/rotate": {
    kind: "limit",
    note: "rateLimit in webhooks.ts",
  },
  "POST /developer/webhooks/:id/test": {
    kind: "limit",
    note: "rateLimit in webhooks.ts",
  },
  "POST /developer/webhooks/deliveries/:id/replay": {
    kind: "limit",
    note: "rateLimit in webhooks.ts",
  },
  "POST /discussions/ask-search": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "POST /p/:slug/follow": {
    kind: "limit",
    note: "rateLimit in partners.ts",
  },
  "POST /partners": {
    kind: "limit",
    note: "rateLimit in partners.ts",
  },
  "POST /partners/:slug/announcements": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "POST /partners/:slug/campaigns": {
    kind: "limit",
    note: "rateLimit in partners.ts",
  },
  "POST /partners/:slug/campaigns/:id/cancel": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "POST /partners/:slug/members": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "POST /referrals/admin/flags/:referrer": {
    kind: "admin",
    note: "staff only (ADMIN_WALLETS or moderator), under the write backstop",
  },
  "POST /referrals/claim": {
    kind: "limit",
    note: "rateLimit in share.ts",
  },
  "POST /referrals/code": {
    kind: "limit",
    note: "rateLimit in share.ts",
  },
  "POST /teams": {
    kind: "limit",
    note: "checkCreateLimits in teams.ts",
  },
  "POST /teams/:slug/disband": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "POST /teams/:slug/invites": {
    kind: "limit",
    note: "rateLimit in teams.ts",
  },
  "POST /teams/:slug/join": {
    kind: "limit",
    note: "rateLimit in teams.ts",
  },
  "POST /teams/:slug/leave": {
    kind: "limit",
    note: "rateLimit in teams.ts",
  },
  "POST /teams/:slug/links": {
    kind: "limit",
    note: "rateLimit in teams.ts",
  },
  "POST /teams/:slug/matches": {
    kind: "limit",
    note: "rateLimit in teams.ts",
  },
  "POST /teams/:slug/matches/:id/answer": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "POST /teams/:slug/members/remove": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "POST /teams/:slug/members/role": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "POST /teams/:slug/transfer": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "PUT /admin/partners/:slug/keys": {
    kind: "admin",
    note: "staff only (ADMIN_WALLETS or moderator), under the write backstop",
  },
  "PUT /partners/:slug/brand": {
    kind: "limit",
    note: "rateLimit in partners.ts",
  },
  "PUT /partners/:slug/campaigns/:id/rewards": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
  "PUT /partners/:slug/logo": {
    kind: "backstop",
    note: "signed-in write; per-session write backstop (FEATURE_ABUSE_RULES)",
  },
};

describe("rate-limit table", () => {
  const writes = inventory().filter((r) => WRITES.has(r.method));

  it("has a row for every write route, and no row for a route that is gone", () => {
    const missing = writes.map((r) => r.key).filter((k) => !(k in TABLE));
    expect(missing, "write routes with no limit rule").toEqual([]);
    const stale = Object.keys(TABLE).filter((k) => !writes.some((r) => r.key === k));
    expect(stale).toEqual([]);
  });

  it("rows that claim a limiter have one in their router file or the shared game code", () => {
    const all = Object.values(sources).join("\n");
    expect(all).toMatch(/rateLimit\(/);
    expect(all).toMatch(/localLimit\(/);
    for (const [key, row] of Object.entries(TABLE)) {
      if (row.kind !== "limit") continue;
      expect(row.note, key).toBeTruthy();
    }
  });

  it("the backstop caps a write route with no limit of its own, only while the flag is on", async () => {
    resetLocalLimits();
    const cookie = "__Host-sc_session=backstop-test-token-0001";
    const hit = (flags: Record<string, string>) =>
      callWith("/api/v1/auth/logout", flags, { body: {}, cookie });
    for (let i = 0; i < WRITE_BACKSTOP_PER_MINUTE + 5; i++) {
      expect((await hit({})).status, "flag off").not.toBe(429);
    }
    resetLocalLimits();
    let first429 = 0;
    for (let i = 1; i <= WRITE_BACKSTOP_PER_MINUTE + 5; i++) {
      const res = await hit({ FEATURE_ABUSE_RULES: "on" });
      if (res.status === 429 && !first429) first429 = i;
    }
    expect(first429).toBe(WRITE_BACKSTOP_PER_MINUTE + 1);
    // Another session isn't affected.
    const other = await callWith(
      "/api/v1/auth/logout",
      { FEATURE_ABUSE_RULES: "on" },
      { body: {}, cookie: "__Host-sc_session=another-token-xxxxxxxx" },
    );
    expect(other.status).not.toBe(429);
    resetLocalLimits();
  });
});
