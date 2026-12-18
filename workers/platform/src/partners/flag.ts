// Owned by workstream: partners. Anything but "on" fails closed: 404 on every route, no cron work.
import type { Env } from "../lib/env";

export const partnersOn = (env: Pick<Env, "FEATURE_PARTNERS">): boolean =>
  env.FEATURE_PARTNERS === "on";
