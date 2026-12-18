// GET /api/v1/health/deep: every dependency the game needs, checked now, answered as
// `ok | degraded | down` per component. Costs at most six subrequests and is remembered for
// 30 seconds per isolate (a burst of status-page viewers makes one round of probes). The body has
// no secrets and no internals: components carry a plain sentence, never a URL or an error text.
import type { Env } from "../lib/env";
import { components as buildComponents, type Probes, takeReading, defaultProbes } from "./probes";
import { type Component, overall, type Status } from "./status";

export const DEEP_CACHE_MS = 30_000;

export interface DeepHealth {
  status: Status;
  checkedAt: number; // unix seconds
  components: Component[];
}

let cached: { at: number; value: Promise<DeepHealth> } | undefined;

export function resetDeepHealth(): void {
  cached = undefined;
}

export async function computeDeepHealth(
  env: Env,
  probes: Probes = defaultProbes,
  now = Date.now(),
): Promise<DeepHealth> {
  const { reading } = await takeReading(env, { probes, now, live: true });
  const comps = buildComponents(reading, !!env.CRANK_STATUS_URL);
  return { status: overall(comps), checkedAt: Math.floor(now / 1000), components: comps };
}

export function deepHealth(
  env: Env,
  probes: Probes = defaultProbes,
  now = Date.now(),
): Promise<DeepHealth & { cached: boolean }> {
  if (cached && now - cached.at < DEEP_CACHE_MS) {
    return cached.value.then((v) => ({ ...v, cached: true }));
  }
  const value = computeDeepHealth(env, probes, now);
  cached = { at: now, value };
  value.catch(() => {
    if (cached?.value === value) cached = undefined;
  });
  return value.then((v) => ({ ...v, cached: false }));
}
