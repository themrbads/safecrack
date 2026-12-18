// The health sampler: one row a minute in `health_samples` (about 1,440 rows a day, one D1
// write each plus one for the daily total). Its cost in a cron tick:
//   quiet minute: 2 D1 calls (one read batch, one write batch)
//   live minute (every 5th, :03 :08 ...): the 6 probes of takeReading plus 1 more D1 batch
//   every 15th minute (:07 :22 ...): 1 more call to Cloudflare's analytics, if a token is set
// It also decides when to alert (alerts.ts) and keeps today's quota level for load shedding.
import type { CronBudget } from "../lib/cron-budget";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { changes, type AlertKey, type AlertRow, sendAlert } from "./alerts";
import { components as buildComponents, type Probes, takeReading, defaultProbes } from "./probes";
import {
  fetchUsage,
  levelFor,
  type QuotaMetric,
  QUOTA_METRICS,
  rememberLevel,
  utcDay,
  effectiveLevel,
} from "./quota";
import {
  BAD_STATE,
  burnState,
  fromCode,
  type Component,
  type ComponentId,
  type Status,
  LABELS,
  overall,
  stateCode,
} from "./status";

export const LIVE_EVERY = 5;
export const LIVE_OFFSET = 3;
export const QUOTA_EVERY = 15;
export const QUOTA_OFFSET = 7;
export const KEEP_DAYS = 35;

export const isLiveMinute = (minute: number) => minute % LIVE_EVERY === LIVE_OFFSET;
export const isQuotaMinute = (minute: number) => minute % QUOTA_EVERY === QUOTA_OFFSET;

const LIVE_IDS: ComponentId[] = ["cache", "rpc", "indexer", "oracle", "crank", "realtime"];
export const codeOf = (s: Status): number => ["ok", "degraded", "down", "unknown"].indexOf(s);

interface SampleRow {
  ts: number;
  state: number;
  live: number;
  components: string | null;
}

/** The live components of the last live sample, so a quiet minute does not forget an outage. */
export function carried(samples: SampleRow[], now: number): Component[] {
  const last = samples.find((s) => s.live === 1 && now - s.ts <= 6 * 60);
  if (!last?.components) return [];
  try {
    const map = JSON.parse(last.components) as Record<string, number>;
    return LIVE_IDS.flatMap((id) => (map[id] === undefined ? [] : [fromCode(id, map[id])]));
  } catch {
    return [];
  }
}

/** Bad minutes and total samples within the last `secs`, from samples newest first. */
export function windowCounts(
  samples: { ts: number; state: number }[],
  now: number,
  secs: number,
): [number, number] {
  let bad = 0;
  let total = 0;
  for (const s of samples) {
    if (now - s.ts > secs) break;
    total++;
    if (s.state >= BAD_STATE) bad++;
  }
  return [bad, total];
}

export interface SamplerDeps {
  probes?: Probes;
  fetcher?: typeof fetch;
}

export async function runSampler(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil"> | undefined,
  scheduledTime: number,
  deps: SamplerDeps = {},
): Promise<void> {
  if (env.FEATURE_STATUS !== "on") return;
  const minute = new Date(scheduledTime).getUTCMinutes();
  const ts = Math.floor(scheduledTime / 60_000) * 60;
  const live = isLiveMinute(minute);
  const day = utcDay(scheduledTime);
  const db = env.DB;

  const { reading, extra } = await takeReading(env, {
    probes: deps.probes ?? defaultProbes,
    fetcher: deps.fetcher,
    now: scheduledTime,
    live,
    extra: [
      db
        .prepare("SELECT ts, state, live, components FROM health_samples ORDER BY ts DESC LIMIT ?1")
        .bind(live ? 360 : 5),
      db.prepare("SELECT key, state, since, last_sent FROM health_alerts"),
      db.prepare("SELECT metric, used FROM quota_usage WHERE day = ?1").bind(day),
    ],
  });
  const samples = (extra[0]?.results ?? []) as unknown as SampleRow[];
  const alertRows = (extra[1]?.results ?? []) as unknown as AlertRow[];
  const usage: Partial<Record<QuotaMetric, number>> = {};
  for (const r of (extra[2]?.results ?? []) as unknown as { metric: QuotaMetric; used: number }[]) {
    usage[r.metric] = r.used;
  }

  // Components: all fresh on a live minute; on a quiet one the D1-based ones plus what the last
  // live minute found.
  let comps = buildComponents(reading, !!env.CRANK_STATUS_URL);
  if (!live) {
    const old = carried(samples, ts);
    comps = comps.map((c) => old.find((o) => o.id === c.id) ?? c);
  }
  const status = overall(comps);
  const state = stateCode(status);

  // Quota: ask Cloudflare every 15 minutes, keep the answer, work out the shed level.
  const writes: D1PreparedStatement[] = [];
  let level = effectiveLevel(env, levelFor(usage));
  if (isQuotaMinute(minute)) {
    const fresh = await fetchUsage(env, day, deps.fetcher);
    if (fresh) {
      for (const m of QUOTA_METRICS) {
        usage[m] = fresh[m];
        writes.push(
          db
            .prepare(
              `INSERT INTO quota_usage (metric, day, used, updated_at) VALUES (?1, ?2, ?3, ?4)
               ON CONFLICT(metric, day) DO UPDATE SET used = ?3, updated_at = ?4`,
            )
            .bind(m, day, fresh[m], ts),
        );
      }
      level = effectiveLevel(env, levelFor(usage));
    }
  }
  writes.unshift(
    db
      .prepare(
        `INSERT OR REPLACE INTO health_samples
           (ts, state, overdue_rounds, failing_jobs, dead_letters, shed_level, rpc_ms, indexer_lag,
            oracle_age, crank_age, live, components)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
      )
      .bind(
        ts,
        state,
        reading.db?.overdueRounds ?? 0,
        reading.db?.failingJobs ?? 0,
        reading.db?.deadLetters ?? 0,
        level,
        reading.rpc.ms,
        reading.indexerLag,
        reading.oracle.age,
        reading.crankAge,
        live ? 1 : 0,
        JSON.stringify(Object.fromEntries(comps.map((c) => [c.id, codeOf(c.status)]))),
      ),
    db
      .prepare(
        `INSERT INTO health_daily (day, minutes, degraded, down) VALUES (?1, 1, ?2, ?3)
         ON CONFLICT(day) DO UPDATE SET minutes = minutes + 1, degraded = degraded + ?2, down = down + ?3`,
      )
      .bind(day, state === 1 ? 1 : 0, state >= 2 ? 1 : 0),
  );

  rememberLevel(levelFor(usage), scheduledTime);

  // Alerts: only changes of state are sent.
  const withNew = [{ ts, state }, ...samples.filter((s) => s.ts !== ts)];
  const current: Partial<Record<AlertKey, string>> = {};
  for (const r of alertRows) current[r.key] = r.state;
  const burn = live
    ? (() => {
        const m5 = windowCounts(withNew, ts, 300);
        const h1 = windowCounts(withNew, ts, 3600);
        const m30 = windowCounts(withNew, ts, 1800);
        const h6 = windowCounts(withNew, ts, 21600);
        // Too little history (a fresh install) must not look like a burning budget.
        return burnState({
          m5,
          m30,
          h1: h1[1] >= 30 ? h1 : [0, 1],
          h6: h6[1] >= 120 ? h6 : [0, 1],
        });
      })()
    : null;
  const bad = comps
    .filter((c) => c.status === "degraded" || c.status === "down")
    .map((c) => LABELS[c.id]);
  const due = changes({ current, samples: withNew, burn, level, badComponents: bad });
  for (const c of due) {
    writes.push(
      db
        .prepare(
          `INSERT INTO health_alerts (key, state, since, last_sent) VALUES (?1, ?2, ?3, ?3)
           ON CONFLICT(key) DO UPDATE SET state = ?2, since = ?3, last_sent = ?3`,
        )
        .bind(c.key, c.state, ts),
    );
  }
  if (minute === 30) {
    const cutoff = ts - KEEP_DAYS * 86_400;
    writes.push(
      db.prepare("DELETE FROM health_samples WHERE ts < ?1").bind(cutoff),
      db
        .prepare("DELETE FROM health_daily WHERE day < ?1")
        .bind(utcDay((ts - 400 * 86_400) * 1000)),
      db.prepare("DELETE FROM quota_usage WHERE day < ?1").bind(utcDay((ts - 7 * 86_400) * 1000)),
      db
        .prepare("DELETE FROM dead_letters WHERE resolved_at IS NOT NULL AND resolved_at < ?1")
        .bind(ts - 30 * 86_400),
    );
  }
  await db.batch(writes);

  for (const c of due) {
    log("warn", "health.alert", { key: c.key, state: c.state });
    await sendAlert(env, ctx, c, scheduledTime, deps.fetcher);
  }
}

export const healthSamplerJob = {
  name: "health-sampler",
  run: async (
    env: Env,
    ctx: ExecutionContext,
    scheduledTime: number,
    budget?: CronBudget,
  ): Promise<void> => {
    // budget.fetch counts the probes, the usage query and the webhook against the tick's 50.
    await runSampler(env, ctx, scheduledTime, { fetcher: budget?.fetch });
  },
};
