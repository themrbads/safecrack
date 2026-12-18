-- Analytics rollups (workstream: analytics-data, ADR 0037, docs/research/funnels-retention-cohorts.md).
-- Everything here is derived from the indexer's read model and the app tables by the hourly
-- `analytics` cron job, so it can be dropped and rebuilt at any time (POST /api/v1/admin/analytics/rebuild).
-- Only aggregates are ever served. The two player tables hold wallets, as `tickets` already does,
-- and no route reads them out.

-- One value per day, metric and breakdown. day is a UTC YYYY-MM-DD, or the Monday of a cohort
-- week, or the word 'other' for small cohorts merged together. dim is '' unless the metric has a
-- breakdown (mode, bucket, community id). A breakdown with fewer than 5 players is merged into
-- dim 'other' before it is written.
CREATE TABLE IF NOT EXISTS analytics_daily (
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  dim TEXT NOT NULL DEFAULT '',
  value INTEGER NOT NULL,
  PRIMARY KEY (day, metric, dim)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS analytics_daily_by_metric ON analytics_daily (metric, day);

-- Who has played, by day. INSERT OR IGNORE makes a second scan of the same tickets a no-op.
CREATE TABLE IF NOT EXISTS analytics_player_days (
  wallet TEXT NOT NULL,
  day TEXT NOT NULL,
  PRIMARY KEY (wallet, day)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS analytics_player_days_by_day ON analytics_player_days (day, wallet);

-- First and last day each wallet played (cohorts, new vs returning, churn).
CREATE TABLE IF NOT EXISTS analytics_players (
  wallet TEXT PRIMARY KEY,
  first_day TEXT NOT NULL,
  last_day TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS analytics_players_by_first ON analytics_players (first_day);

-- The job's place: the ticket scan cursor, the next day to freeze, the day the slow pass last ran.
CREATE TABLE IF NOT EXISTS analytics_state (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- The ticket scan reads by entry time. (One more index on the indexer's table: a few hundred
-- extra row writes a day at the current volume.)
CREATE INDEX IF NOT EXISTS tickets_by_entry_at ON tickets (entry_at, address);

-- One row per hand-run AI evaluation (scripts/ai-eval.mjs posts its totals here with the admin
-- secret). Counts only: no question text, no answers.
CREATE TABLE IF NOT EXISTS analytics_eval_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ran_at INTEGER NOT NULL,
  model TEXT NOT NULL,
  cases INTEGER NOT NULL,
  passed INTEGER NOT NULL,
  groups TEXT NOT NULL DEFAULT '{}'       -- JSON {group: {cases, passed}}
);
