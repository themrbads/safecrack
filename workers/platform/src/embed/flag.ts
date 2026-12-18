// Owned by workstream: embed-portal. Feature switches (wrangler.jsonc vars). Only "on" turns a
// feature on; anything else, or a missing var, is off and the routes answer 404.
export const embedOn = (env: { FEATURE_EMBED?: string }) => env.FEATURE_EMBED === "on";
export const portalOn = (env: { FEATURE_DEVELOPER_PORTAL?: string }) =>
  env.FEATURE_DEVELOPER_PORTAL === "on";
