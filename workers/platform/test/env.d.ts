import type { D1Migration } from "cloudflare:test";
import type { Env as AppEnv } from "../src/lib/env";

// `env` from cloudflare:test is typed by the generated worker-configuration.d.ts; add what the
// app's own Env and the test setup add on top.
declare global {
  namespace Cloudflare {
    interface Env extends AppEnv {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
