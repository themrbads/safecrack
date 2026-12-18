// Security flags (workstream: security-compliance). Each one is a Worker var that must be exactly
// "on"; unset, "off", "ON" or anything else fails closed (the feature does nothing).
import type { Env } from "../lib/env";

export type SecurityFlag =
  | "FEATURE_CSP_ENFORCE"
  | "FEATURE_PLAY_LIMITS"
  | "FEATURE_AGE_GATE"
  | "FEATURE_ABUSE_RULES"
  | "FEATURE_ADMIN_FRESH_SIGNIN";

export const flagOn = (env: Partial<Pick<Env, SecurityFlag>>, flag: SecurityFlag): boolean =>
  env[flag] === "on";

/** UTC day, YYYY-MM-DD. */
export const utcDay = (secs: number): string => new Date(secs * 1000).toISOString().slice(0, 10);

/** The next UTC midnight after `secs`, in unix seconds. */
export const nextUtcMidnight = (secs: number): number => (Math.floor(secs / 86400) + 1) * 86400;
