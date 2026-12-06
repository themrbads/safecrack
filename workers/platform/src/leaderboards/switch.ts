// The one switch for everything the boards do: the Worker var FEATURE_LEADERBOARDS = "on".
// (Its own file so the faucet, the job and the routes share it without importing each other.)
export const enabledFor = (env: { FEATURE_LEADERBOARDS?: string }) =>
  env.FEATURE_LEADERBOARDS === "on";
