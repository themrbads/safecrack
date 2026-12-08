// GET /status and /shadow: read-only, no secrets, nothing that could move money. Hosts only for RPC.
import { type Env, resolveMode } from "./env";
import { POOLS } from "./deployment";
import { poolsFor } from "./runtime";
import { getStates } from "./store";

const SHADOW_MAX = 2000;

export async function statusBody(env: Env, nowSecs: number): Promise<Record<string, unknown>> {
  const { mode, reason } = resolveMode(env);
  const livePools = poolsFor(env, mode);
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
    .catch(() => ({
      results: [] as { pool: string; roundId: number; at: number }[],
    }));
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
    // Set only for the one-pool canary: live mode then drives just these addresses.
    livePools: livePools.length === POOLS.length ? "all" : livePools.map((p) => p.address),
    pools: POOLS.map((p) => ({
      name: p.name,
      address: p.address,
      retired: p.retired,
    })),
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

/**
 * What the planner wanted and whether the parity script has matched it to a real transaction.
 * Oldest first, at most `limit` rows (cap SHADOW_MAX). `truncated` is true when more rows exist after
 * the last one returned: ask again with `after` set to `nextAfter`. A reader that ignores `truncated`
 * would silently drop the newest plans, so the parity script fails on it.
 */
export async function shadowBody(
  env: Env,
  since: number,
  limit: number,
  after = 0,
): Promise<Record<string, unknown>> {
  const n = Math.min(Math.max(1, Math.floor(limit) || 500), SHADOW_MAX);
  const { results } = await env.DB.prepare(
    `SELECT id, action_key AS key, action, pool, round, round_id AS roundId, detail, planned_at AS plannedAt
       FROM crank_shadow_log WHERE planned_at >= ?1 AND id > ?2 ORDER BY id LIMIT ?3`,
  )
    .bind(since, Math.max(0, Math.floor(after) || 0), n + 1)
    .all<{ id: number }>();
  const truncated = results.length > n;
  const rows = truncated ? results.slice(0, n) : results;
  return {
    since,
    count: rows.length,
    rows,
    truncated,
    nextAfter: truncated ? (rows[rows.length - 1]?.id ?? null) : null,
  };
}
