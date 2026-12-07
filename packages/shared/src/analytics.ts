// Analytics contract (workstream: analytics-data, ADR 0027): the names and shapes the rollup job,
// the admin API and the dashboard agree on. Browser-safe. Everything here is an aggregate: no
// wallet, handle, post text or question appears in any of these types.

/** A breakdown with fewer players than this is merged into "other" (ADR 0027, decision 3). */
export const ANALYTICS_MIN_CELL = 5;
/** Dim (or day, for cohort rows) of the merged small cells. */
export const ANALYTICS_OTHER = "other";

/** Metrics the daily pass writes, one value per (day, metric, dim). */
export const DAILY_METRICS = [
  "dau", // players with a ticket that UTC day
  "wau", // distinct players in the 7 days ending that day
  "mau", // distinct players in the 30 days ending that day
  "new_players", // first ticket ever is that day
  "returning_players", // dau minus new_players
  "tickets", // tickets entered that day
  "tickets_by_mode", // dim: mode id; small cells merged
  "players_by_mode", // dim: mode id; small cells merged
  "vaults", // vaults that locked that day with at least one ticket
  "vaults_by_size", // dim: tickets in the vault, bucket (VAULT_SIZE_BUCKETS)
  "crowd_rounds", // vaults counted in the crowd rows below
  "crowd_yes", // calls answered YES across those vaults
  "crowd_calls", // all calls in those vaults
  "crowd_consensus_legs", // calls where at least 70% of tickets agreed
  "crowd_decided_legs", // calls with tickets and no tie
  "crowd_majority_right", // decided calls the majority got right (settled vaults only)
  "crowd_decided_settled", // decided calls in settled vaults
  "community_joins", // dim: community id (public ones) or "other"
  "community_posts", // dim: community id (public ones) or "other"
  "public_posts", // posts and replies on the public feed
  "ai_answers", // counters the assistant reports (ADR 0027, "AI health")
  "ai_cached",
  "ai_fallback",
  "ai_up",
  "ai_down",
] as const;

/** Metrics the slow pass (once a UTC day) rewrites in full. */
export const SLOW_METRICS = [
  "cohort_size", // dim "", day: Monday of the first-ticket week, or "other"
  "ret_d1", // cohort players with a ticket the day after their first
  "ret_d1_base", // cohort players old enough to be measured for D1
  "ret_d7",
  "ret_d7_base",
  "ret_d30",
  "ret_d30_base",
  "fn_signed_in", // day: Monday of the sign-in week, or "other"
  "fn_first_ticket",
  "fn_first_ticket_days", // days from sign-in to the first ticket, summed over those who played
  "fn_second_day", // played on at least 2 different days
  "fn_regular", // played on at least 3 different days
  "churn_total", // day: today. Players ever seen
  "churn_active", // a ticket in the last 14 days
  "churn_churned", // last ticket 14 or more days ago
] as const;

export type DailyMetric = (typeof DAILY_METRICS)[number];
export type SlowMetric = (typeof SLOW_METRICS)[number];
export type AnalyticsMetric = DailyMetric | SlowMetric;

/** Counters the assistant may report with `countAi` (workers/platform/src/analytics/ai.ts). */
export const AI_COUNTERS = ["ai_answers", "ai_cached", "ai_fallback", "ai_up", "ai_down"] as const;
export type AiCounter = (typeof AI_COUNTERS)[number];

/** Players per vault buckets, label order. */
export const VAULT_SIZE_BUCKETS = ["1-4", "5-9", "10-24", "25+"] as const;

/** Retention ages (days after the first ticket). Definition in ADR 0027. */
export const RETENTION_DAYS = [1, 7, 30] as const;
/** A player with no ticket for this many days counts as churned. */
export const CHURN_DAYS = 14;
/** How many weekly cohorts the slow pass keeps. */
export const COHORT_WEEKS = 12;

// ---------------------------------------------------------------------------------------------
// Panel payloads (GET /api/v1/admin/analytics/<panel>). Plain numbers, no wallets.

export interface AnalyticsPlayersDay {
  day: string;
  dau: number;
  wau: number;
  mau: number;
  newPlayers: number;
  returningPlayers: number;
  tickets: number;
}
export interface AnalyticsPlayersPanel {
  days: AnalyticsPlayersDay[];
  /** Tickets per active player over the range, or null when nobody played. */
  ticketsPerPlayer: number | null;
  byMode: { mode: string; tickets: number; playerDays: number }[];
  vaults: { total: number; sizes: { bucket: string; vaults: number }[] };
  updatedAt: number | null;
}

export interface AnalyticsRetentionCohort {
  /** Monday of the first-ticket week, or "other" for the merged small cohorts. */
  week: string;
  size: number;
  d1: { retained: number; base: number };
  d7: { retained: number; base: number };
  d30: { retained: number; base: number };
}
export interface AnalyticsRetentionPanel {
  cohorts: AnalyticsRetentionCohort[];
  churn: { day: string; total: number; active: number; churned: number } | null;
  updatedAt: number | null;
}

export interface AnalyticsFunnelWeek {
  week: string;
  signedIn: number;
  firstTicket: number;
  /** Average days from sign-in to first ticket, or null when nobody in the week played. */
  avgDaysToFirstTicket: number | null;
  secondDay: number;
  regular: number;
}
export interface AnalyticsFunnelPanel {
  weeks: AnalyticsFunnelWeek[];
  updatedAt: number | null;
}

export interface AnalyticsCrowdDay {
  day: string;
  rounds: number;
  /** Share of calls answered YES, 0..1. */
  yesShare: number | null;
  consensusShare: number | null;
  majorityRightShare: number | null;
}
export interface AnalyticsCrowdPanel {
  days: AnalyticsCrowdDay[];
  updatedAt: number | null;
}

export interface AnalyticsEngagementPanel {
  days: { day: string; joins: number; posts: number; publicPosts: number }[];
  /** Public communities with enough players in the range, plus "other". */
  communities: { id: string; joins: number; posts: number }[];
  /** Tournaments are not live yet: the dashboard shows an empty state until they are. */
  tournaments: { live: boolean; entries: number };
  updatedAt: number | null;
}

export interface AnalyticsAiPanel {
  day: string;
  neurons: { bucket: string; used: number; cap: number; calls: number }[];
  totalUsed: number;
  totalCap: number;
  askers: number | null;
  questions: number | null;
  /** Share of answers, 0..1, or null while the assistant has not reported any. */
  cacheHitRate: number | null;
  fallbackRate: number | null;
  thumbs: { up: number; down: number };
  evalPassRate: number | null;
  evalRunAt: number | null;
  /** The assistant's tables are missing (its migration has not run here). */
  available: boolean;
}

// ---------------------------------------------------------------------------------------------
// New PostHog events (docs/analytics/dashboards.md). Properties are buckets and counts only.

export const ANALYTICS_EVENT_PROPS = {
  community_joined: ["join_mode", "from"],
  community_post_created: ["kind", "has_media"],
  tournament_joined: ["format"],
  assistant_asked: ["bucket"],
  ai_answer_rated: ["rating", "bucket"],
} as const satisfies Record<string, readonly string[]>;

/** What the assistant's question type buckets are called in `assistant_asked.bucket`. */
export const QUESTION_BUCKETS = [
  "my_stats",
  "round",
  "rules",
  "onboarding",
  "market",
  "community",
  "other",
] as const;
export type QuestionBucket = (typeof QUESTION_BUCKETS)[number];

/** Property names no new event may carry: they would identify a player or hold their words. */
export const FORBIDDEN_PROP =
  /wallet|address|handle|name|email|text|body|question|answer|message|post_id|ticket_id|phone|ip$|token|secret|key/i;

/** Keeps only the listed properties of a new event. Anything else is dropped before it is sent. */
export function allowedProps(
  event: keyof typeof ANALYTICS_EVENT_PROPS,
  props: Record<string, unknown> | undefined,
): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  const allow: readonly string[] = ANALYTICS_EVENT_PROPS[event];
  for (const k of allow) {
    const v = props?.[k];
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean" || v === null) {
      out[k] = typeof v === "string" ? v.slice(0, 40) : v;
    }
  }
  return out;
}
