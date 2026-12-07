// Owned by workstream: solana-extras. Flags are "on" | "off"; anything but "on" fails closed.
import type { Env } from "../lib/env";

export const oraclePanelOn = (env: Pick<Env, "FEATURE_ORACLE_PANEL">) =>
  env.FEATURE_ORACLE_PANEL === "on";
export const credentialsOn = (env: Pick<Env, "FEATURE_CREDENTIALS">) =>
  env.FEATURE_CREDENTIALS === "on";
export const botsOn = (env: Pick<Env, "FEATURE_BOTS">) => env.FEATURE_BOTS === "on";
export const solanaPayOn = (env: Pick<Env, "FEATURE_SOLANA_PAY">) =>
  env.FEATURE_SOLANA_PAY === "on";
