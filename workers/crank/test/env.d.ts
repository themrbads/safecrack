import type { D1Migration } from "cloudflare:test";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      OPS_KEY?: string;
      RPC_URLS?: string;
    }
  }
}
