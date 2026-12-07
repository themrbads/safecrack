// Bindings, secrets and the two flags of the crank Worker (ADR 0022).
import type { RoundLifecycle } from "./lifecycle";
import type { CrankLoop } from "./loop";

export interface Env {
  /** The platform's D1 database (read model + the crank_* tables of migration 0028). */
  DB: D1Database;
  CRANK_LOOP: DurableObjectNamespace<CrankLoop>;
  ROUND_LIFECYCLE: Workflow<LifecycleParams>;
  ENVIRONMENT?: string;
  PROGRAM_ID: string;
  /** "on" plans and records to crank_shadow_log, sends nothing, needs no secret. Anything else: off. */
  FEATURE_CRANK_SHADOW?: string;
  /** "on" allows signing and sending (needs OPS_KEY). Anything else: off. */
  FEATURE_CRANK_LIVE?: string;
  /** Secret. Ops wallet, JSON array of 64 bytes. Set by the orchestrator only. */
  OPS_KEY?: string;
  /** Secret. Comma list of RPC endpoints, preferred first. */
  RPC_URLS?: string;
  /** Secret. Used when RPC_URLS is unset (same key as the platform Worker). */
  RPC_URL?: string;
  /**
   * Var. Comma list of pool addresses. When set, live mode drives only these pools (the one-pool canary
   * before the cutover); shadow always plans every pool. Empty or unset: all pools.
   */
  CRANK_LIVE_POOLS?: string;
  /** Var. SOL floor for opening mode rounds (positive number, default 2). */
  MIN_OPS_SOL?: string;
}

export interface LifecycleParams {
  pool: string;
  round: string;
  roundId: number;
}

export type CrankMode = "off" | "shadow" | "live";

const on = (v: string | undefined) => v === "on";

/**
 * What the Worker may do. Live needs both the flag and the key: a live flag with no key does nothing
 * and says why in /status, it never falls back to anything else.
 */
export function resolveMode(
  env: Pick<Env, "FEATURE_CRANK_SHADOW" | "FEATURE_CRANK_LIVE" | "OPS_KEY">,
): {
  mode: CrankMode;
  reason?: string;
} {
  if (on(env.FEATURE_CRANK_LIVE)) {
    return env.OPS_KEY
      ? { mode: "live" }
      : { mode: "off", reason: "live flag on but OPS_KEY is not set" };
  }
  if (on(env.FEATURE_CRANK_SHADOW)) return { mode: "shadow" };
  return { mode: "off", reason: "both flags off" };
}
