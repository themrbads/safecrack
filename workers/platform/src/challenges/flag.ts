// Owned by workstream: head-to-head. FEATURE_HEAD_TO_HEAD gate. Anything but "on" fails closed.
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";

export const challengesOn = (env: Pick<Env, "FEATURE_HEAD_TO_HEAD">): boolean =>
  env.FEATURE_HEAD_TO_HEAD === "on";

/** The 404 every route answers while the flag is off. */
export function assertOn(env: Pick<Env, "FEATURE_HEAD_TO_HEAD">): void {
  if (!challengesOn(env)) throw new ApiException("not_found", "Route not found");
}
