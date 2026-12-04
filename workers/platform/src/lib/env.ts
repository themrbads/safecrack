// Shared helpers (platform-core owns; any workstream may add small helpers here).
import type { SafecrackEvent } from "@safecrack/shared";

export interface Env {
  DB: D1Database;
  CACHE: KVNamespace;
  VAULT_ROOM: DurableObjectNamespace;
  // AI: Ai; // Wave 5
  ASSETS: Fetcher;
  // Indexer (workstream: indexer)
  EVENTS: Queue<{ events: SafecrackEvent[] }>;
  PROGRAM_ID: string;
  RPC_URL?: string; // secret: Helius devnet URL (public devnet answers 403 to Workers)
  HELIUS_WEBHOOK_SECRET?: string; // secret: the webhook's authHeader value
  INDEXER_ADMIN_SECRET?: string; // secret: bearer token for /api/v1/internal/indexer/*
  // FILES: R2Bucket; // enable together with r2_buckets in wrangler.jsonc
}

export type AppBindings = { Bindings: Env; Variables: { requestId: string } };
