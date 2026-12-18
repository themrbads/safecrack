// Shared helpers (platform-core owns; any workstream may add small helpers here).
import type { SafecrackEvent } from "@safecrack/shared";
import type { PushSender } from "../notifications/sender";
import type { WebhookQueueMessage } from "../webhooks/fanout";
import type { RateLimiter } from "./rate-limit";

export interface Env {
  DB: D1Database;
  CACHE: KVNamespace;
  VAULT_ROOM: DurableObjectNamespace;
  RATE_LIMITER: DurableObjectNamespace<RateLimiter>;
  /** Web Push outbox drainer (workstream: notifications). One instance, "push". */
  PUSH_SENDER: DurableObjectNamespace<PushSender>;
  /** Workers AI binding (workstream: ai-assistant). Only src/ai/gateway.ts calls it. Absent in tests. */
  AI?: Ai;
  ASSETS: Fetcher;
  // FILES: R2Bucket; // enable together with r2_buckets in wrangler.jsonc
  /** "production" | "staging" | "development" (wrangler.jsonc vars). */
  ENVIRONMENT?: string;
  /** Secret. Solana RPC (Helius). Required: public devnet RPC blocks Workers (CF-Worker header). */
  RPC_URL?: string;
  /** Secret. Platform hot key as a JSON array of 64 bytes: pays fees, funds the faucet. */
  HOT_KEY?: string;
  /** Secret. HMAC key for stateless sign-in nonces (32+ random bytes, any string). Required. */
  NONCE_SECRET?: string;
  /** Secret. Turnstile secret key. Unset: staging/dev skip the check, production refuses. */
  TURNSTILE_SECRET?: string;
  // Indexer (workstream: indexer)
  EVENTS: Queue<{ events: SafecrackEvent[] }>;
  PROGRAM_ID: string;
  /** Secret. The Helius webhook's authHeader value. */
  HELIUS_WEBHOOK_SECRET?: string;
  /** Secret. Bearer token for /api/v1/internal/indexer/* (scripts/reindex.mjs). */
  INDEXER_ADMIN_SECRET?: string;
  // Sharing and referrals (workstream: sharing-growth). "on" turns a feature on; anything else is off.
  /** Open Graph tags, /og cards, share API and Blinks. */
  FEATURE_SHARE?: string;
  /** Referral links, attribution and /api/v1/referrals. */
  FEATURE_REFERRALS?: string;
  /** Blinks may return a relayer-signed ticket to buy (docs/adr/0007). Off: view-and-tail only. */
  FEATURE_BLINK_BUY?: string;
  /** Var. Comma-separated wallets with full admin rights (moderation, review lists). */
  ADMIN_WALLETS?: string;
  /** Var. "heuristic" (default) or "ai" (Wave 5 Workers AI classifier, capped, heuristic fallback). */
  MODERATION_CLASSIFIER?: string;
  /** "on" serves /api/v1/admin/analytics and runs the analytics rollup job (workstream: analytics-data). */
  FEATURE_ANALYTICS?: string;
  /** "on" serves /insights, /rounds and /exports and runs the crowd rollup (workstream: insights). */
  FEATURE_INSIGHTS?: string;
  /** "cached" serves only exports already in export_cache (when D1 reads run low, ADR 0008). */
  EXPORTS_MODE?: string;
  // Communities (workstream: communities)
  /** Var. Only "on" serves /api/v1/communities, /discover/communities and runs the cron job. */
  FEATURE_COMMUNITIES?: string;
  // Profiles (workstream: profiles-stats)
  /** Var. "off" turns every /api/v1/profiles route into a 404. */
  FEATURE_PROFILES?: string;
  // Leaderboards (workstream: leaderboards)
  /** "on" serves /api/v1/leaderboards and runs the board job; anything else hides both. */
  FEATURE_LEADERBOARDS?: string;
  /** "on" turns on the progression API and its cron job (workstream: progression). */
  FEATURE_PROGRESSION?: string;
  // Notifications (workstream: notifications). Flags are "on" | "off" (wrangler.jsonc vars).
  /** "on": the inbox API and app bell are live. Off: notify() still stores inbox rows. */
  FEATURE_NOTIFICATIONS?: string;
  /** "on" (with FEATURE_NOTIFICATIONS): Web Push goes out. */
  FEATURE_PUSH?: string;
  /** Secrets. VAPID key pair (scripts/gen-vapid.mjs) and an https contact URL for push services. */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  // Chat (workstream: chat). Flags are "on" | "off"; off answers 404 and never wakes the room.
  CHAT_ROOM: DurableObjectNamespace<import("../realtime/chat-room").ChatRoom>;
  FEATURE_CHAT?: string;
  FEATURE_CHAT_DMS?: string;
  FEATURE_CHAT_GROUPS?: string;
  // Observability (workstream: observability-reliability). Flags are "on" | "off".
  /** "on": /health/deep, /status, the minute health sampler and load shedding. */
  FEATURE_STATUS?: string;
  /** "on": unexpected Worker errors are also sent to Sentry or PostHog (src/observability/report.ts). */
  FEATURE_ERROR_REPORTING?: string;
  /** Secret. Sentry DSN (Developer plan). Optional; without it errors go to PostHog or logs only. */
  SENTRY_DSN?: string;
  /** Var. PostHog project key and host for `$exception` events when there is no Sentry DSN. */
  POSTHOG_KEY?: string;
  POSTHOG_HOST?: string;
  /** Secret. Discord-style webhook that receives alerts (optional). */
  ALERT_WEBHOOK_URL?: string;
  /** Var. https URL of the crank Worker's /status (crank-cloudflare); unset: crank health is "unknown". */
  CRANK_STATUS_URL?: string;
  /** Secret and var. Cloudflare API token with Account Analytics Read, and the account id, for the quota meter. */
  CF_ANALYTICS_TOKEN?: string;
  CF_ACCOUNT_ID?: string;
  /** Var. 0 to 4: force load shedding to at least this level (src/observability/quota.ts). */
  SHED_LEVEL?: string;
  // Spectator mode and community challenges (workstream: spectator-events). "on" | "off"; off answers 404.
  /** "on" serves /api/v1/spectate/:target and accepts reaction frames on vault and tournament rooms. */
  FEATURE_SPECTATOR?: string;
  /** "on" serves /api/v1/community-challenges and runs the tracking job. */
  FEATURE_COMMUNITY_CHALLENGES?: string;
  // Public API (workstream: public-api)
  /** Var. Only "on" serves /api/v1/public/* and /api/v1/developer/*; anything else answers 404. */
  FEATURE_PUBLIC_API?: string;
  // Webhooks (workstream: sdk-webhooks)
  /** Var. Only "on" serves /api/v1/developer/webhooks/*, /api/v1/public/events and delivers webhooks. */
  FEATURE_WEBHOOKS?: string;
  /** Secret. Master key every endpoint's signing secret is derived from (32+ random bytes, any string). */
  WEBHOOK_MASTER_SECRET?: string;
  /** Deliveries to send: one message `{ d: <delivery id> }` each (and `{ fan }` for a deferred fan-out). */
  WEBHOOKS: Queue<WebhookQueueMessage>;
  /** Deliveries that used up every attempt (kept 4 days for inspection). */
  WEBHOOKS_DLQ: Queue<{ d: string; endpoint: string; reason: string }>;
  // Vault modes (workstream: vault-modes)
  /** "on" shows special vaults in /api/v1/modes; anything else (default "off") shows classic only. */
  FEATURE_MODES?: string;
  // Teams (workstream: teams)
  /** Var. Only "on" serves /api/v1/teams, team chat and runs the teams cron job. */
  FEATURE_TEAMS?: string;
  // AI (workstream: ai-assistant, ADR 0023)
  /** "on" serves /api/v1/assistant; anything else fails closed with 404. Off in production. */
  FEATURE_AI?: string;
  /** Kill switch: "on" makes every runAi() answer {ok:false, reason:"flag_off"}. */
  AI_DISABLED?: string;
  /** Overrides AI_DEFAULT_MODEL when Cloudflare retires a model. */
  AI_MODEL?: string;
  // Head-to-head (workstream: head-to-head)
  /** "on" serves /api/v1/challenges, notifies and runs the cron job; anything else is a 404. */
  FEATURE_HEAD_TO_HEAD?: string;
  // Partners (workstream: partners)
  /** Only "on" serves /api/v1/partners, /api/v1/p, /api/v1/admin/partners and runs the cron job. */
  FEATURE_PARTNERS?: string;
  // Tournaments (workstream: tournaments)
  /** Only "on" serves /api/v1/tournaments and runs the tournaments job; anything else is a 404. */
  FEATURE_TOURNAMENTS?: string;
  // AI summaries (workstream: ai-market-community). Flags are "on" | "off"; only "on" serves or runs.
  /** "on" serves /api/v1/market/brief and runs the market brief job. */
  FEATURE_AI_MARKET?: string;
  /** "on" serves community digests, trending topics and discussion search and runs their job. */
  FEATURE_AI_COMMUNITY?: string;
  /** Optional secret. A free CoinGecko demo key (no card); the public API works without one. */
  COINGECKO_API_KEY?: string;
  /** Vectorize index `safecrack-posts` (384 dimensions, cosine). Unbound: search stays keyword. */
  VECTORIZE?: VectorizeIndex;
  // Embed and developer portal (workstream: embed-portal)
  /** "on" serves /embed.js, /embed/* and /api/v1/embed/*; anything else answers 404. */
  FEATURE_EMBED?: string;
  /** "on" lets the Worker serve the developer portal screens (/play/developers/*); else 404. */
  FEATURE_DEVELOPER_PORTAL?: string;
  // Solana extras (workstream: solana-extras). Flags are "on" | "off"; anything else is off.
  /** "on": /api/v1/oracle/* and the oracle cron job. */
  FEATURE_ORACLE_PANEL?: string;
  /** "on": /api/v1/game/calls/* (sponsored relay for call-market trades, ADR 0038). */
  FEATURE_CALL_MARKETS?: string;
  /** "on": /api/v1/credentials/*. */
  FEATURE_CREDENTIALS?: string;
  /** "on": /api/v1/bots/* (Discord and Telegram). */
  FEATURE_BOTS?: string;
  /** "on": the Solana Pay QR link on the vault page. */
  FEATURE_SOLANA_PAY?: string;
  /** Secret. Discord application public key (hex) for verifying interaction signatures. */
  DISCORD_PUBLIC_KEY?: string;
  /** Secret. Value given to Telegram `setWebhook` as `secret_token`. */
  TELEGRAM_WEBHOOK_SECRET?: string;
  /** Secret. BotFather token; only needed for result posts, not for command replies. */
  TELEGRAM_BOT_TOKEN?: string;
  /** Var. The bot's username (no @), so commands addressed to other bots in a group are ignored. */
  TELEGRAM_BOT_USERNAME?: string;
  /** Var. Public app URL put in bot posts; the cron job has no request to take it from. */
  PUBLIC_APP_URL?: string;
  /** Var. "on" turns on the social-graph routes (follows, feed, discovery, privacy, mutes). */
  FEATURE_SOCIAL_GRAPH?: string;
  // Security and compliance (workstream: security-compliance). Each flag is "on" or off.
  /** "on": the app's CSP is enforced. Anything else: Content-Security-Policy-Report-Only. */
  FEATURE_CSP_ENFORCE?: string;
  /** "on": daily ticket limit, session reminder and cool-off (routes and enforcement). */
  FEATURE_PLAY_LIMITS?: string;
  /** "on": the 18+ gate and the legal acceptance routes. */
  FEATURE_AGE_GATE?: string;
  /** "on": faucet caps, abuse signals and reward holds. */
  FEATURE_ABUSE_RULES?: string;
  /** "on": admin writes need a sign-in under 10 minutes old and leave an admin_audit row. */
  FEATURE_ADMIN_FRESH_SIGNIN?: string;
  /** Secret. Rotation window: the old NONCE_SECRET, accepted next to the new one for 24 h. */
  NONCE_SECRET_PREVIOUS?: string;
  /** Secret. Rotation window: the old webhook secret, accepted next to the new one for 24 h. */
  HELIUS_WEBHOOK_SECRET_PREVIOUS?: string;
  /** Secret. Salt for the daily IP hash (abuse signals). Falls back to NONCE_SECRET. */
  IP_HASH_SECRET?: string;
}

export type AppBindings = {
  Bindings: Env;
  Variables: { requestId: string; wallet?: string };
};
