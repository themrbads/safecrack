// Owned by workstream: embed-portal. Feature switches (wrangler.jsonc vars). Only "on" turns a
// feature on; anything else, or a missing var, is off and the routes answer 404.
import type { Env } from "../lib/env";

export const embedOn = (env: Pick<Env, "FEATURE_EMBED">) => env.FEATURE_EMBED === "on";
export const portalOn = (env: Pick<Env, "FEATURE_DEVELOPER_PORTAL">) =>
  env.FEATURE_DEVELOPER_PORTAL === "on";
