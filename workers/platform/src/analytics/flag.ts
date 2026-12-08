// Owned by workstream: analytics-data. FEATURE_ANALYTICS (wrangler.jsonc vars): "on" serves the
// admin analytics routes and runs the rollup job; anything else (default "off") hides both.
import type { Env } from "../lib/env";

export const analyticsOn = (env: Pick<Env, "FEATURE_ANALYTICS">) => env.FEATURE_ANALYTICS === "on";
