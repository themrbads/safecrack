// GET /status and /shadow: read-only, no secrets, nothing that could move money. Hosts only for RPC.
import { type Env, resolveMode } from "./env";
import { POOLS } from "./deployment";
import { getStates } from "./store";

const SHADOW_MAX = 2000;

export async function statusBody(env: Env, nowSecs: number): Promise<Record<string, unknown>> {
  const { mode, reason } = resolveMode(env);
  const states = await getStates(env.DB).catch(() => ({}));
  const lease = await env.DB.prepare(
    "SELECT holder, epoch, expires_at FROM crank_lease WHERE name = 'crank'",
  )
    .first<{ holder: string; epoch: number; expires_at: number }>()
    .catch(() => null);
  const { results: last } = await env.DB.prepare(
    `SELECT pool, MAX(round_id) AS roundId, MAX(finished_at) AS at FROM crank_runs
       WHERE action IN ('settle','void_round') AND status = 'confirmed' GROUP BY pool`,
  )
    .all<{ pool: string; roundId: number; at: number }>()
    .catch(() => ({ results: [] as { pool: string; roundId: number; at: number }[] }));
  const { results: counts } = await env.DB.prepare(
    "SELECT status, COUNT(*) AS n FROM crank_runs WHERE started_at >= ?1 GROUP BY status",
  )
    .bind(nowSecs - 86_400)
    .all<{ status: string; n: number }>()
    .catch(() => ({ results: [] as { status: string; n: number }[] }));
  return {
    ok: true,
    now: nowSecs,
    mode,
    reason: reason ?? null,
    environment: env.ENVIRONMENT ?? null,
    pools: POOLS.map((p) => ({ name: p.name, address: p.address, retired: p.retired })),
    // The holder is a random id, not a secret, but the first characters are plenty.
    lease: lease
      ? {
          holder: lease.holder.slice(0, 8),
          epoch: lease.epoch,
          expiresIn: lease.expires_at - nowSecs,
        }
      : null,
    lastTick: (states as Record<string, unknown>).last_tick ?? null,
    lastError: (states as Record<string, unknown>).last_error ?? null,
    lastSettled: last,
    runsLast24h: Object.fromEntries(counts.map((c) => [c.status, c.n])),
  };
}

/** What the planner wanted and whether the parity script has matched it to a real transaction. */
export async function shadowBody(
  env: Env,
  since: number,
  limit: number,
): Promise<Record<string, unknown>> {
  const n = Math.min(Math.max(1, Math.floor(limit) || 500), SHADOW_MAX);
  const { results } = await env.DB.prepare(
    `SELECT action_key AS key, action, pool, round, round_id AS roundId, detail, planned_at AS plannedAt
       FROM crank_shadow_log WHERE planned_at >= ?1 ORDER BY planned_at LIMIT ?2`,
  )
    .bind(since, n)
    .all();
  return { since, count: results.length, rows: results };
}
