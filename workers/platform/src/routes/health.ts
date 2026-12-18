// Health, status and the operator view (workstream: observability-reliability).
//   GET  /health/deep                          live check of every dependency (FEATURE_STATUS)
//   GET  /status                               what the status page shows: state, 24 h strip, SLOs
//   GET  /admin/ops                            job results, dead letters, quota (ADMIN_WALLETS)
//   POST /admin/ops/dead-letters/:id/resolve   mark a dead letter as looked at (ADMIN_WALLETS)
// Plain GET /health lives in routes/index.ts and never depends on anything. All of these answer
// 404 while FEATURE_STATUS is not "on". Reads D1 only (the minute sampler does the probing), so
// a crowd on the status page costs one cached batch per isolate a minute, never RPC calls.
import { Hono, type MiddlewareHandler } from "hono";
import { requireSession } from "../auth/session";
import type { AppBindings, Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { deepHealth } from "../observability/health";
import {
  QUOTA_LABELS,
  QUOTA_LIMITS,
  QUOTA_METRICS,
  type QuotaMetric,
  levelFor,
  percent,
  shedAt,
  utcDay,
} from "../observability/quota";
import {
  AVAILABILITY_TARGET,
  COMPONENT_IDS,
  type Component,
  fromCode,
  LABELS,
  overall,
  stateName,
} from "../observability/status";
import { adminWallets } from "../safety/sanctions";

export const healthRoutes = new Hono<AppBindings>();

const requireStatus = (env: Env) => {
  if (env.FEATURE_STATUS !== "on") throw new ApiException("not_found", "Route not found");
};

/** 404 before anything else (even before the session check) while the flag is off. */
const gate: MiddlewareHandler<AppBindings> = async (c, next) => {
  requireStatus(c.env);
  await next();
};

const label = (c: Component) => ({ ...c, label: LABELS[c.id] });

describeRoute({
  method: "get",
  path: "/api/v1/health/deep",
  summary: "Live check of every dependency (flag FEATURE_STATUS). Cached 30 s.",
  tags: ["meta"],
});
healthRoutes.get("/health/deep", async (c) => {
  requireStatus(c.env);
  // Edge cache for 15 s, so a crowd on this URL costs one set of probes per data centre, not
  // one per isolate (the per-isolate cache in deepHealth stays as the second layer).
  const edge = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const hit = await edge?.match(c.req.raw).catch(() => undefined);
  if (hit) return hit;
  const h = await deepHealth(c.env);
  c.header("cache-control", "public, max-age=15");
  const res = c.json({
    status: h.status,
    checkedAt: h.checkedAt,
    cached: h.cached,
    components: h.components.map(label),
  });
  if (edge) c.executionCtx.waitUntil(edge.put(c.req.raw, res.clone()).catch(() => undefined));
  return res;
});

// ---------------------------------------------------------------------------------------------
// GET /status

const STRIP_BUCKET_SECS = 600; // ten minutes: 144 cells a day
const STATUS_CACHE_MS = 60_000;
/** A sample older than this means the sampler itself stopped (the page then says "unknown"). */
const STALE_SECS = 5 * 60;

interface StatusBody {
  status: "ok" | "degraded" | "down" | "unknown";
  updatedAt: number | null;
  stale: boolean;
  components: (Component & { label: string })[];
  strip: { ts: number; state: number }[];
  slo: {
    availabilityTarget: number;
    availability30d: number | null;
    budgetUsedPct: number | null;
    roundsOnTime30d: { pct: number | null; total: number };
    indexerLagP95: number | null;
  };
  load: "normal" | "busy" | "limited";
  shed: string[];
}

let statusCache: { at: number; body: StatusBody } | undefined;
export function resetStatusCache(): void {
  statusCache = undefined;
}

const p95 = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)] ?? null;
};

export async function readStatus(env: Env, now = Date.now()): Promise<StatusBody> {
  if (statusCache && now - statusCache.at < STATUS_CACHE_MS) return statusCache.body;
  const nowSecs = Math.floor(now / 1000);
  const db = env.DB;
  const day = utcDay(now);
  const out = await db.batch([
    db.prepare("SELECT ts, state, components FROM health_samples ORDER BY ts DESC LIMIT 1"),
    db
      .prepare(
        `SELECT (ts / ?2) * ?2 AS ts, MAX(state) AS state FROM health_samples
         WHERE ts > ?1 GROUP BY ts / ?2 ORDER BY ts`,
      )
      .bind(nowSecs - 86_400, STRIP_BUCKET_SECS),
    db
      .prepare("SELECT minutes, down FROM health_daily WHERE day > ?1")
      .bind(utcDay(now - 31 * 86_400_000)),
    db.prepare("SELECT metric, used FROM quota_usage WHERE day = ?1").bind(day),
    db
      .prepare(
        `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN closed_at - end_ts <= 120 THEN 1 ELSE 0 END), 0) AS ok
         FROM rounds WHERE state IN (1, 2) AND tickets > 0 AND closed_at IS NOT NULL AND end_ts > ?1`,
      )
      .bind(nowSecs - 30 * 86_400),
    db
      .prepare(
        "SELECT indexer_lag AS lag FROM health_samples WHERE live = 1 AND ts > ?1 AND indexer_lag IS NOT NULL",
      )
      .bind(nowSecs - 86_400),
  ]);
  const latest = out[0]?.results[0] as
    | { ts: number; state: number; components: string | null }
    | undefined;
  const map: Record<string, number> = latest?.components ? JSON.parse(latest.components) : {};
  const stale = !latest || nowSecs - latest.ts > STALE_SECS;
  const comps = COMPONENT_IDS.map((id) => fromCode(id, latest ? map[id] : 3));
  const daily = (out[2]?.results ?? []) as { minutes: number; down: number }[];
  const minutes = daily.reduce((a, r) => a + r.minutes, 0);
  const downMin = daily.reduce((a, r) => a + r.down, 0);
  const availability = minutes > 0 ? 1 - downMin / minutes : null;
  const usage: Partial<Record<QuotaMetric, number>> = {};
  for (const r of (out[3]?.results ?? []) as { metric: QuotaMetric; used: number }[])
    usage[r.metric] = r.used;
  const level = levelFor(usage);
  const rounds = out[4]?.results[0] as { total: number; ok: number } | undefined;
  const body: StatusBody = {
    status: stale ? "unknown" : overall(comps),
    updatedAt: latest?.ts ?? null,
    stale,
    components: comps.map(label),
    strip: ((out[1]?.results ?? []) as { ts: number; state: number }[]).map((r) => ({
      ts: r.ts,
      state: r.state,
    })),
    slo: {
      availabilityTarget: AVAILABILITY_TARGET,
      availability30d: availability,
      budgetUsedPct:
        availability === null ? null : ((1 - availability) / (1 - AVAILABILITY_TARGET)) * 100,
      roundsOnTime30d: {
        pct: rounds?.total ? (rounds.ok / rounds.total) * 100 : null,
        total: rounds?.total ?? 0,
      },
      indexerLagP95: p95(((out[5]?.results ?? []) as { lag: number }[]).map((r) => r.lag)),
    },
    load: level >= 2 ? "limited" : level === 1 ? "busy" : "normal",
    shed: shedAt(level),
  };
  statusCache = { at: now, body };
  return body;
}

describeRoute({
  method: "get",
  path: "/api/v1/status",
  summary:
    "State of every part of Safecrack, the last 24 hours and the SLO numbers (flag FEATURE_STATUS).",
  tags: ["meta"],
});
healthRoutes.get("/status", async (c) => {
  requireStatus(c.env);
  const body = await readStatus(c.env);
  c.header("cache-control", "public, max-age=30");
  return c.json(body);
});

// ---------------------------------------------------------------------------------------------
// Operator view

function requireAdmin(env: Env, wallet: string | undefined) {
  if (!wallet || !adminWallets(env).has(wallet)) throw new ApiException("forbidden", "Admins only");
}

describeRoute({
  method: "get",
  path: "/api/v1/admin/ops",
  summary: "Job results, unresolved dead letters, alerts and free-tier usage (ADMIN_WALLETS only).",
  tags: ["meta", "admin"],
  auth: true,
});
healthRoutes.get("/admin/ops", gate, requireSession, async (c) => {
  requireStatus(c.env);
  requireAdmin(c.env, c.get("wallet"));
  const db = c.env.DB;
  const out = await db.batch([
    db.prepare(
      `SELECT name, last_run_at AS lastRunAt, last_ok_at AS lastOkAt, last_fail_at AS lastFailAt,
              last_error AS lastError, consecutive_failures AS failures, last_ms AS ms
       FROM job_runs ORDER BY consecutive_failures DESC, name`,
    ),
    db.prepare(
      `SELECT id, queue, attempts, event_ids AS eventIds, error, created_at AS createdAt
       FROM dead_letters WHERE resolved_at IS NULL ORDER BY created_at DESC LIMIT 50`,
    ),
    db.prepare("SELECT key, state, since FROM health_alerts"),
    db.prepare("SELECT metric, used FROM quota_usage WHERE day = ?1").bind(utcDay(Date.now())),
  ]);
  const used = new Map(
    ((out[3]?.results ?? []) as { metric: string; used: number }[]).map((r) => [r.metric, r.used]),
  );
  return c.json({
    jobs: out[0]?.results ?? [],
    deadLetters: ((out[1]?.results ?? []) as { eventIds: string }[]).map((r) => ({
      ...r,
      eventIds: JSON.parse(r.eventIds) as string[],
    })),
    alerts: out[2]?.results ?? [],
    quota: QUOTA_METRICS.map((m) => ({
      metric: m,
      label: QUOTA_LABELS[m],
      used: used.get(m) ?? null,
      limit: QUOTA_LIMITS[m],
      pct: used.has(m) ? percent(used.get(m) as number, QUOTA_LIMITS[m]) : null,
    })),
  });
});

describeRoute({
  method: "post",
  path: "/api/v1/admin/ops/dead-letters/{id}/resolve",
  summary: "Mark a dead letter as looked at (ADMIN_WALLETS only).",
  tags: ["meta", "admin"],
  auth: true,
});
healthRoutes.post("/admin/ops/dead-letters/:id/resolve", gate, requireSession, async (c) => {
  requireStatus(c.env);
  requireAdmin(c.env, c.get("wallet"));
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) throw new ApiException("bad_request", "Bad id");
  const res = await c.env.DB.prepare(
    "UPDATE dead_letters SET resolved_at = ?2 WHERE id = ?1 AND resolved_at IS NULL",
  )
    .bind(id, Math.floor(Date.now() / 1000))
    .run();
  return c.json({ ok: true, changed: res.meta.changes ?? 0 });
});

export { stateName };
