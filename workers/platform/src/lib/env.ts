// Shared helpers (platform-core owns; any workstream may add small helpers here).
export interface Env {
  DB: D1Database;
  CACHE: KVNamespace;
  VAULT_ROOM: DurableObjectNamespace;
  // AI: Ai; // Wave 5
  ASSETS: Fetcher;
  // FILES: R2Bucket; // enable together with r2_buckets in wrangler.jsonc
}

export type AppBindings = { Bindings: Env; Variables: { requestId: string } };
