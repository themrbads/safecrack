// Calls to the Worker's play-limit routes (workers/platform/src/security/). A 401 means signed
// out and a 404 means the feature is off; both read as "no limits to show" (fail closed).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CoolOffHours, PlayLimitsState, PlayLimitsUpdate } from "../../../../packages/shared/src/security";
import { SafetyError, sapi } from "../safety/api";

export const LIMITS_KEY = ["play-limits", "me"] as const;

export async function getLimits(): Promise<PlayLimitsState | null> {
  try {
    const s = await sapi<PlayLimitsState>("/play-limits/me");
    return s.enabled ? s : null;
  } catch (e) {
    if (e instanceof SafetyError && (e.status === 401 || e.status === 404 || e.status === 0)) return null;
    throw e;
  }
}

export const putLimits = (update: PlayLimitsUpdate) => sapi<PlayLimitsState>("/play-limits/me", "PUT", update);
export const startCoolOff = (hours: CoolOffHours) => sapi<PlayLimitsState>("/play-limits/cool-off", "POST", { hours });

/** Your limits. `data` is null when you are signed out or the feature is off. */
export function useLimits(enabled: boolean) {
  return useQuery({ queryKey: LIMITS_KEY, queryFn: getLimits, enabled, staleTime: 60_000, retry: false });
}

export function useSetLimits() {
  const qc = useQueryClient();
  return (s: PlayLimitsState) => qc.setQueryData(LIMITS_KEY, s);
}
