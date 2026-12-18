// Dashboard reads. Each panel is one D1 call (a batch of two selects) over `analytics_daily`
// and the state table, never a scan of tickets, and is remembered for 5 minutes per isolate.
// Everything returned is an aggregate: there is no wallet anywhere in these types.
import {
  type AnalyticsAiPanel,
  type AnalyticsCrowdPanel,
  type AnalyticsEngagementPanel,
  type AnalyticsFunnelPanel,
  type AnalyticsPlayersPanel,
  type AnalyticsRetentionPanel,
  AI_COUNTERS,
  ANALYTICS_OTHER,
  dayKey,
} from "@safecrack/shared";
import { addDays } from "./days";

export const PANEL_CACHE_SECS = 300;
export const RANGES = [7, 30, 90] as const;

/** Mirrors AI_BUCKET_CAPS in packages/shared/src/ai.ts (ADR 0023). Switch to the import once that merges. */
export const AI_CAPS: Record<string, number> = {
  chat: 5_000,
  market: 2_000,
  community: 1_500,
  moderation: 500,
  embed: 500,
};

interface Cached {
  at: number;
  value: unknown;
}
const cache = new Map<string, Cached>();
export const clearPanelCache = () => cache.clear();

async function cached<T>(key: string, now: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && now - hit.at < PANEL_CACHE_SECS) return hit.value as T;
  const value = await load();
  if (cache.size > 64) cache.clear();
  cache.set(key, { at: now, value });
  return value;
}

interface DailyRow {
  day: string;
  metric: string;
  dim: string;
  value: number;
}

const updatedAt = (db: D1Database, name: string) =>
  db.prepare("SELECT MAX(updated_at) AS t FROM analytics_state WHERE name = ?1").bind(name);

async function readMetrics(
  db: D1Database,
  metrics: readonly string[],
  range: { from: string; to: string } | null,
  state: string,
): Promise<{ rows: DailyRow[]; updated: number | null }> {
  const at = range ? 3 : 1;
  const marks = metrics.map((_, i) => `?${i + at}`).join(",");
  const rows = range
    ? db
        .prepare(
          `SELECT day, metric, dim, value FROM analytics_daily WHERE day BETWEEN ?1 AND ?2 AND metric IN (${marks})`,
        )
        .bind(range.from, range.to, ...metrics)
    : db
        .prepare(`SELECT day, metric, dim, value FROM analytics_daily WHERE metric IN (${marks})`)
        .bind(...metrics);
  const [a, b] = await db.batch([rows, updatedAt(db, state)]);
  return {
    rows: (a?.results ?? []) as unknown as DailyRow[],
    updated: ((b?.results?.[0] as { t: number | null } | undefined)?.t ?? null) as number | null,
  };
}

const rangeOf = (now: number, days: number) => ({
  from: addDays(dayKey(now), -(days - 1)),
  to: dayKey(now),
});
const fillDays = (r: { from: string; to: string }) => {
  const out: string[] = [];
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) out.push(d);
  return out;
};
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

export function playersPanel(
  db: D1Database,
  now: number,
  days: number,
): Promise<AnalyticsPlayersPanel> {
  return cached(`players:${days}`, now, async () => {
    const range = rangeOf(now, days);
    const { rows, updated } = await readMetrics(
      db,
      [
        "dau",
        "wau",
        "mau",
        "new_players",
        "returning_players",
        "tickets",
        "tickets_by_mode",
        "players_by_mode",
        "vaults",
        "vaults_by_size",
      ],
      range,
      "daily",
    );
    const v = (day: string, metric: string, dim = "") =>
      rows.find((r) => r.day === day && r.metric === metric && r.dim === dim)?.value ?? 0;
    const list = fillDays(range).map((day) => ({
      day,
      dau: v(day, "dau"),
      wau: v(day, "wau"),
      mau: v(day, "mau"),
      newPlayers: v(day, "new_players"),
      returningPlayers: v(day, "returning_players"),
      tickets: v(day, "tickets"),
    }));
    const modes = new Map<string, { tickets: number; playerDays: number }>();
    for (const r of rows) {
      if (r.metric !== "tickets_by_mode" && r.metric !== "players_by_mode") continue;
      const m = modes.get(r.dim) ?? { tickets: 0, playerDays: 0 };
      if (r.metric === "tickets_by_mode") m.tickets += r.value;
      else m.playerDays += r.value;
      modes.set(r.dim, m);
    }
    const sizes = new Map<string, number>();
    let vaults = 0;
    for (const r of rows) {
      if (r.metric === "vaults") vaults += r.value;
      if (r.metric === "vaults_by_size") sizes.set(r.dim, (sizes.get(r.dim) ?? 0) + r.value);
    }
    const tickets = list.reduce((s, d) => s + d.tickets, 0);
    const playerDays = list.reduce((s, d) => s + d.dau, 0);
    return {
      days: list,
      ticketsPerPlayer: ratio(tickets, playerDays),
      byMode: [...modes].map(([mode, m]) => ({ mode, ...m })).sort((a, b) => b.tickets - a.tickets),
      vaults: {
        total: vaults,
        sizes: ["1-4", "5-9", "10-24", "25+"].map((bucket) => ({
          bucket,
          vaults: sizes.get(bucket) ?? 0,
        })),
      },
      updatedAt: updated,
    };
  });
}

export function retentionPanel(db: D1Database, now: number): Promise<AnalyticsRetentionPanel> {
  return cached("retention", now, async () => {
    const { rows, updated } = await readMetrics(
      db,
      [
        "cohort_size",
        "ret_d1",
        "ret_d1_base",
        "ret_d7",
        "ret_d7_base",
        "ret_d30",
        "ret_d30_base",
        "churn_total",
        "churn_active",
        "churn_churned",
      ],
      null,
      "slow",
    );
    const by = new Map<string, Record<string, number>>();
    let churnDay = "";
    const churn: Record<string, number> = {};
    for (const r of rows) {
      if (r.metric.startsWith("churn_")) {
        churn[r.metric] = r.value;
        churnDay = r.day;
        continue;
      }
      const o = by.get(r.day) ?? {};
      o[r.metric] = r.value;
      by.set(r.day, o);
    }
    const weeks = [...by.keys()].sort((a, b) =>
      a === ANALYTICS_OTHER ? 1 : b === ANALYTICS_OTHER ? -1 : b.localeCompare(a),
    );
    return {
      cohorts: weeks.map((week) => {
        const o = by.get(week) as Record<string, number>;
        const m = (n: number) => ({
          retained: o[`ret_d${n}`] ?? 0,
          base: o[`ret_d${n}_base`] ?? 0,
        });
        return { week, size: o.cohort_size ?? 0, d1: m(1), d7: m(7), d30: m(30) };
      }),
      churn: churnDay
        ? {
            day: churnDay,
            total: churn.churn_total ?? 0,
            active: churn.churn_active ?? 0,
            churned: churn.churn_churned ?? 0,
          }
        : null,
      updatedAt: updated,
    };
  });
}

export function funnelPanel(db: D1Database, now: number): Promise<AnalyticsFunnelPanel> {
  return cached("funnel", now, async () => {
    const { rows, updated } = await readMetrics(
      db,
      ["fn_signed_in", "fn_first_ticket", "fn_first_ticket_days", "fn_second_day", "fn_regular"],
      null,
      "slow",
    );
    const by = new Map<string, Record<string, number>>();
    for (const r of rows) {
      const o = by.get(r.day) ?? {};
      o[r.metric] = r.value;
      by.set(r.day, o);
    }
    const weeks = [...by.keys()].sort((a, b) =>
      a === ANALYTICS_OTHER ? 1 : b === ANALYTICS_OTHER ? -1 : b.localeCompare(a),
    );
    return {
      weeks: weeks.map((week) => {
        const o = by.get(week) as Record<string, number>;
        return {
          week,
          signedIn: o.fn_signed_in ?? 0,
          firstTicket: o.fn_first_ticket ?? 0,
          avgDaysToFirstTicket: ratio(o.fn_first_ticket_days ?? 0, o.fn_first_ticket ?? 0),
          secondDay: o.fn_second_day ?? 0,
          regular: o.fn_regular ?? 0,
        };
      }),
      updatedAt: updated,
    };
  });
}

export function crowdPanel(
  db: D1Database,
  now: number,
  days: number,
): Promise<AnalyticsCrowdPanel> {
  return cached(`crowd:${days}`, now, async () => {
    const range = rangeOf(now, days);
    const { rows, updated } = await readMetrics(
      db,
      [
        "crowd_rounds",
        "crowd_yes",
        "crowd_calls",
        "crowd_consensus_legs",
        "crowd_decided_legs",
        "crowd_majority_right",
        "crowd_decided_settled",
      ],
      range,
      "daily",
    );
    const v = (day: string, metric: string) =>
      rows.find((r) => r.day === day && r.metric === metric)?.value ?? 0;
    return {
      days: fillDays(range).map((day) => ({
        day,
        rounds: v(day, "crowd_rounds"),
        yesShare: ratio(v(day, "crowd_yes"), v(day, "crowd_calls")),
        consensusShare: ratio(v(day, "crowd_consensus_legs"), v(day, "crowd_calls")),
        majorityRightShare: ratio(v(day, "crowd_majority_right"), v(day, "crowd_decided_settled")),
      })),
      updatedAt: updated,
    };
  });
}

export function engagementPanel(
  db: D1Database,
  now: number,
  days: number,
): Promise<AnalyticsEngagementPanel> {
  return cached(`engagement:${days}`, now, async () => {
    const range = rangeOf(now, days);
    const { rows, updated } = await readMetrics(
      db,
      ["community_joins", "community_posts", "public_posts"],
      range,
      "daily",
    );
    const per = new Map<string, { joins: number; posts: number }>();
    for (const r of rows) {
      if (r.metric === "public_posts") continue;
      const c = per.get(r.dim) ?? { joins: 0, posts: 0 };
      if (r.metric === "community_joins") c.joins += r.value;
      else c.posts += r.value;
      per.set(r.dim, c);
    }
    const v = (day: string, metric: string) =>
      rows.filter((r) => r.day === day && r.metric === metric).reduce((s, r) => s + r.value, 0);
    return {
      days: fillDays(range).map((day) => ({
        day,
        joins: v(day, "community_joins"),
        posts: v(day, "community_posts"),
        publicPosts: v(day, "public_posts"),
      })),
      communities: [...per]
        .map(([id, c]) => ({ id, ...c }))
        .sort((a, b) =>
          a.id === ANALYTICS_OTHER
            ? 1
            : b.id === ANALYTICS_OTHER
              ? -1
              : b.joins + b.posts - (a.joins + a.posts),
        ),
      tournaments: { live: false, entries: 0 },
      updatedAt: updated,
    };
  });
}

export function aiPanel(db: D1Database, now: number): Promise<AnalyticsAiPanel> {
  return cached("ai", now, async () => {
    const day = dayKey(now);
    const empty: AnalyticsAiPanel = {
      day,
      neurons: Object.entries(AI_CAPS).map(([bucket, cap]) => ({ bucket, used: 0, cap, calls: 0 })),
      totalUsed: 0,
      totalCap: Object.values(AI_CAPS).reduce((s, n) => s + n, 0),
      askers: null,
      questions: null,
      cacheHitRate: null,
      fallbackRate: null,
      thumbs: { up: 0, down: 0 },
      evalPassRate: null,
      evalRunAt: null,
      available: false,
    };
    const counters = db
      .prepare(
        `SELECT metric, value FROM analytics_daily WHERE day = ?1 AND metric IN (${AI_COUNTERS.map((_, i) => `?${i + 2}`).join(",")})`,
      )
      .bind(day, ...AI_COUNTERS);
    const evals = db.prepare(
      "SELECT ran_at, cases, passed FROM analytics_eval_runs ORDER BY ran_at DESC, id DESC LIMIT 1",
    );
    let budget: { bucket: string; used: number; calls: number }[] | null = null;
    let usage: { askers: number; questions: number } | null = null;
    try {
      const [b, u] = await db.batch([
        db.prepare("SELECT bucket, used, calls FROM ai_budget WHERE day = ?1").bind(day),
        db
          .prepare(
            "SELECT COUNT(*) AS askers, COALESCE(SUM(count), 0) AS questions FROM ai_usage_user WHERE day = ?1",
          )
          .bind(day),
      ]);
      budget = (b?.results ?? []) as unknown as { bucket: string; used: number; calls: number }[];
      usage = (u?.results?.[0] ?? null) as { askers: number; questions: number } | null;
    } catch {
      /* the assistant's tables are not in this database yet: the panel says so */
    }
    const [c, e] = await db.batch([counters, evals]);
    const n = new Map(
      ((c?.results ?? []) as unknown as { metric: string; value: number }[]).map((r) => [
        r.metric,
        r.value,
      ]),
    );
    const last = (e?.results?.[0] ?? null) as {
      ran_at: number;
      cases: number;
      passed: number;
    } | null;
    const answers = n.get("ai_answers") ?? 0;
    const neurons = empty.neurons.map((x) => {
      const row = budget?.find((r) => r.bucket === x.bucket);
      return row ? { ...x, used: row.used, calls: row.calls } : x;
    });
    return {
      ...empty,
      neurons,
      totalUsed: neurons.reduce((s, x) => s + x.used, 0),
      askers: usage ? usage.askers : null,
      questions: usage ? usage.questions : null,
      cacheHitRate: ratio(n.get("ai_cached") ?? 0, answers),
      fallbackRate: ratio(n.get("ai_fallback") ?? 0, answers),
      thumbs: { up: n.get("ai_up") ?? 0, down: n.get("ai_down") ?? 0 },
      evalPassRate: last ? ratio(last.passed, last.cases) : null,
      evalRunAt: last?.ran_at ?? null,
      available: budget !== null,
    };
  });
}
