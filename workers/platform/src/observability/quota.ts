// Free-tier quota meter and load shedding. Cloudflare's own analytics are the only exact source
// of "how much have we used today", so the sampler asks the GraphQL API every 15 minutes (when
// CF_ANALYTICS_TOKEN is set) and keeps today's numbers in `quota_usage`. At 70% an alert goes
// out; from 85% non-essential work stops, in a fixed order, so the game itself keeps its share.
import type { Env } from "../lib/env";
import { log } from "../lib/log";

export const QUOTA_METRICS = [
  "requests",
  "d1_reads",
  "d1_writes",
  "do_requests",
  "queue_ops",
] as const;
export type QuotaMetric = (typeof QUOTA_METRICS)[number];

/** Daily free limits (Workers Free, D1 Free, Queues Free). AGENTS.md lists the same numbers. */
export const QUOTA_LIMITS: Record<QuotaMetric, number> = {
  requests: 100_000,
  d1_reads: 5_000_000,
  d1_writes: 100_000,
  do_requests: 100_000,
  queue_ops: 10_000,
};

export const QUOTA_LABELS: Record<QuotaMetric, string> = {
  requests: "Worker requests",
  d1_reads: "Database reads",
  d1_writes: "Database writes",
  do_requests: "Live-room requests",
  queue_ops: "Queue operations",
};

/** Percent of the free limit at which things happen. */
export const ALERT_AT = 70;
/**
 * Work that stops, in this order. Only work that something really checks with isShed() is listed:
 * the two cron jobs in cron.ts. The 90% and 95% steps are kept as levels 3 and 4 (the status
 * page and alerts report them) but pause nothing yet: presence and app polling do not read
 * isShed(), so listing them here would be a claim nothing keeps.
 */
export const SHED_STEPS = [
  { at: 85, work: ["trending", "leaderboards"] },
  { at: 90, work: [] },
  { at: 95, work: [] },
] as const;
export type Shed = "trending" | "leaderboards";

/** 0 fine, 1 alert only (70%+), 2 and up: trending and leaderboards off. Levels 3 and 4 pause nothing more yet. */
export type ShedLevel = 0 | 1 | 2 | 3 | 4;

export const percent = (used: number, limit: number): number =>
  limit > 0 ? (used / limit) * 100 : 0;

/** The highest percentage over all metrics decides the level. */
export function levelFor(usage: Partial<Record<QuotaMetric, number>>): ShedLevel {
  let top = 0;
  for (const m of QUOTA_METRICS) top = Math.max(top, percent(usage[m] ?? 0, QUOTA_LIMITS[m]));
  if (top >= SHED_STEPS[2].at) return 4;
  if (top >= SHED_STEPS[1].at) return 3;
  if (top >= SHED_STEPS[0].at) return 2;
  return top >= ALERT_AT ? 1 : 0;
}

/** Everything that is switched off at a level, cumulative. */
export function shedAt(level: number): Shed[] {
  const out: Shed[] = [];
  SHED_STEPS.forEach((step, i) => {
    if (level >= i + 2) out.push(...step.work);
  });
  return out;
}

/** A manual override (Worker var SHED_LEVEL, 0 to 4) wins when it is higher than the measured one. */
export function effectiveLevel(env: Pick<Env, "SHED_LEVEL">, measured: number): ShedLevel {
  const manual = Number(env.SHED_LEVEL ?? 0);
  const n = Math.max(measured, Number.isFinite(manual) ? manual : 0);
  return Math.max(0, Math.min(4, Math.trunc(n))) as ShedLevel;
}

// ---------------------------------------------------------------------------------------------
// Today's usage, read from D1 by the sampler and cached for the isolate.

export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

let cache: { at: number; level: number } | undefined;
const CACHE_MS = 60_000;

/** Called by the sampler after it reads quota_usage, so jobs in the same tick see it for free. */
export function rememberLevel(level: number, now = Date.now()): void {
  cache = { at: now, level };
}

export function forgetLevel(): void {
  cache = undefined;
}

/**
 * Current shed level for this isolate: the cached one (set by the sampler or an earlier read),
 * else one D1 read. Errors fail open (0): shedding is a safety valve, never a reason to stop
 * the game.
 */
export async function currentLevel(env: Env, now = Date.now()): Promise<ShedLevel> {
  if (cache && now - cache.at < CACHE_MS) return effectiveLevel(env, cache.level);
  try {
    const { results } = await env.DB.prepare("SELECT metric, used FROM quota_usage WHERE day = ?1")
      .bind(utcDay(now))
      .all<{ metric: QuotaMetric; used: number }>();
    const usage: Partial<Record<QuotaMetric, number>> = {};
    for (const r of results) usage[r.metric] = r.used;
    cache = { at: now, level: levelFor(usage) };
  } catch (err) {
    log("warn", "quota.read_failed", { err: String(err) });
    cache = { at: now, level: 0 };
  }
  return effectiveLevel(env, cache.level);
}

/** True when `work` is switched off right now. Reads at most one cached D1 row set a minute. */
export async function isShed(env: Env, work: Shed): Promise<boolean> {
  if (env.FEATURE_STATUS !== "on") return false;
  return shedAt(await currentLevel(env)).includes(work);
}

// ---------------------------------------------------------------------------------------------
// Cloudflare GraphQL Analytics: today's usage for the account.

const GQL = "https://api.cloudflare.com/client/v4/graphql";

/**
 * One query for every metric. Dataset names are from docs/research/cloudflare-extras.md; the
 * filter field names (`datetime_*` for Workers, `date_*` for the rest) follow Cloudflare's
 * schema but could not be tried without a token yet. A wrong name makes the whole call fail,
 * which fetchUsage treats as "unknown" (no shedding, one warning line), never as an outage.
 */
export function usageQuery(accountTag: string, day: string): { query: string; variables: object } {
  return {
    query: `query Usage($acc: String!, $d: Date!, $t0: Time!, $t1: Time!) {
      viewer { accounts(filter: { accountTag: $acc }) {
        workers: workersInvocationsAdaptive(limit: 1000, filter: { datetime_geq: $t0, datetime_leq: $t1 }) {
          sum { requests }
        }
        d1: d1AnalyticsAdaptiveGroups(limit: 1000, filter: { date_geq: $d, date_leq: $d }) {
          sum { rowsRead rowsWritten }
        }
        durable: durableObjectsInvocationsAdaptiveGroups(limit: 1000, filter: { date_geq: $d, date_leq: $d }) {
          sum { requests }
        }
        queues: queueMessageOperationsAdaptiveGroups(limit: 1000, filter: { date_geq: $d, date_leq: $d }) {
          sum { billableOperations }
        }
      } }
    }`,
    variables: { acc: accountTag, d: day, t0: `${day}T00:00:00Z`, t1: `${day}T23:59:59Z` },
  };
}

interface Sums {
  sum?: Record<string, number>;
}
/** Pick our numbers out of the GraphQL answer. Missing datasets read as 0 (not as an error). */
export function parseUsage(json: unknown): Record<QuotaMetric, number> {
  const acc = (
    json as {
      data?: { viewer?: { accounts?: Record<string, Sums[] | undefined>[] } };
    }
  )?.data?.viewer?.accounts?.[0];
  const total = (rows: Sums[] | undefined, field: string): number =>
    Math.round((rows ?? []).reduce((a, r) => a + Number(r.sum?.[field] ?? 0), 0));
  return {
    requests: total(acc?.workers, "requests"),
    d1_reads: total(acc?.d1, "rowsRead"),
    d1_writes: total(acc?.d1, "rowsWritten"),
    do_requests: total(acc?.durable, "requests"),
    queue_ops: total(acc?.queues, "billableOperations"),
  };
}

/** One subrequest. Returns null when the token or account id is missing or the call fails. */
export async function fetchUsage(
  env: Env,
  day: string,
  fetcher: typeof fetch = fetch,
): Promise<Record<QuotaMetric, number> | null> {
  if (!env.CF_ANALYTICS_TOKEN || !env.CF_ACCOUNT_ID) return null;
  try {
    const res = await fetcher(GQL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(usageQuery(env.CF_ACCOUNT_ID, day)),
    });
    if (!res.ok) {
      log("warn", "quota.fetch_failed", { status: res.status });
      return null;
    }
    const json = (await res.json()) as { errors?: unknown[] };
    if (json.errors?.length) {
      log("warn", "quota.graphql_errors", { count: json.errors.length });
      return null;
    }
    return parseUsage(json);
  } catch (err) {
    log("warn", "quota.fetch_threw", { err: String(err) });
    return null;
  }
}
