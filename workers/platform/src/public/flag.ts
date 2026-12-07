// Owned by workstream: public-api. Only "on" turns the public API and the developer routes on.
import type { Env } from "../lib/env";

export const publicApiOn = (env: Pick<Env, "FEATURE_PUBLIC_API">) =>
  env.FEATURE_PUBLIC_API === "on";
