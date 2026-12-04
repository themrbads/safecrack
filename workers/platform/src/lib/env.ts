// Shared helpers (platform-core owns; any workstream may add small helpers here).
import type { SafecrackEvent } from "@safecrack/shared";
import type { RateLimiter } from "./rate-limit";

export interface Env {
  DB: D1Database;
  CACHE: KVNamespace;
  VAULT_ROOM: DurableObjectNamespace;
  RATE_LIMITER: DurableObjectNamespace<RateLimiter>;
  // AI: Ai; // Wave 5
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
  /** Comma-separated wallets allowed on admin review lists. */
  ADMIN_WALLETS?: string;
  // Profiles (workstream: profiles-stats)
  /** Var. "off" turns every /api/v1/profiles route into a 404. */
  FEATURE_PROFILES?: string;
  // Notifications (workstream: notifications). Flags are "on" | "off" (wrangler.jsonc vars).
  /** "on": the inbox API and app bell are live. Off: notify() still stores inbox rows. */
  FEATURE_NOTIFICATIONS?: string;
  /** "on" (with FEATURE_NOTIFICATIONS): Web Push goes out. */
  FEATURE_PUSH?: string;
  /** Secrets. VAPID key pair (scripts/gen-vapid.mjs) and an https contact URL for push services. */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}

export type AppBindings = {
  Bindings: Env;
  Variables: { requestId: string; wallet?: string };
};
