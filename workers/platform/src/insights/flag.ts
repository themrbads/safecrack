// Owned by workstream: insights. FEATURE_INSIGHTS (wrangler.jsonc vars): "on" serves the
// insights and export routes and runs the rollup job; anything else (default "off") hides both.
import type { Env } from "../lib/env";

export const insightsOn = (env: Pick<Env, "FEATURE_INSIGHTS">) => env.FEATURE_INSIGHTS === "on";
