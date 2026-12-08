-- Observability and reliability (workstream: observability-reliability). App-side health data
-- only: nothing here is money or results, and none of it needs a backup (see docs/ops/slos.md).

-- One row a minute (written by the sampler job). Raw numbers, so thresholds can change without
-- rewriting history. state: 0 ok, 1 degraded, 2 down. Pruned after 35 days.
CREATE TABLE IF NOT EXISTS health_samples (
  ts INTEGER PRIMARY KEY,            -- unix seconds, start of the minute
  state INTEGER NOT NULL DEFAULT 0,
  overdue_rounds INTEGER NOT NULL DEFAULT 0,  -- rounds with tickets, over 2 minutes past their end, not settled
  failing_jobs INTEGER NOT NULL DEFAULT 0,    -- jobs with 3 or more failures in a row
  dead_letters INTEGER NOT NULL DEFAULT 0,    -- unresolved queue messages that ran out of retries
  shed_level INTEGER NOT NULL DEFAULT 0,      -- 0 to 4, see src/observability/quota.ts
  -- Live probes run every fifth minute; NULL in between.
  rpc_ms INTEGER,
  indexer_lag INTEGER,               -- seconds; 0 when the newest chain transaction is already indexed
  oracle_age INTEGER,                -- seconds since the Pyth feeds last published (oldest of the two)
  crank_age INTEGER,                 -- seconds since the crank's last tick
  live INTEGER NOT NULL DEFAULT 0,   -- 1 on the minutes that ran the live probes
  components TEXT                    -- JSON {component: 0 ok | 1 degraded | 2 down | 3 unknown}
);

-- Running totals per UTC day, so the 30-day availability number reads 30 rows, not 43,200.
CREATE TABLE IF NOT EXISTS health_daily (
  day TEXT PRIMARY KEY,              -- YYYY-MM-DD
  minutes INTEGER NOT NULL DEFAULT 0,
  degraded INTEGER NOT NULL DEFAULT 0,
  down INTEGER NOT NULL DEFAULT 0
);

-- The latest result of each cron job. Written on failure, on recovery, and every 15 minutes.
CREATE TABLE IF NOT EXISTS job_runs (
  name TEXT PRIMARY KEY,
  last_run_at INTEGER NOT NULL,
  last_ok_at INTEGER,
  last_fail_at INTEGER,
  last_error TEXT,                   -- redacted, at most 200 characters
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_ms INTEGER
);

-- Queue messages that failed every retry. The consumer acks them after writing the row, so the
-- events stay in `chain_events` and can be replayed (scripts/reindex.mjs). resolved_at is set by
-- an admin once they have looked.
CREATE TABLE IF NOT EXISTS dead_letters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  queue TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  event_ids TEXT NOT NULL,           -- JSON, at most 20 envelope ids
  error TEXT NOT NULL,               -- redacted, at most 200 characters
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS dead_letters_open ON dead_letters (resolved_at, created_at DESC);

-- Today's free-tier usage per metric, from Cloudflare's analytics (every 15 minutes).
CREATE TABLE IF NOT EXISTS quota_usage (
  metric TEXT NOT NULL,              -- requests | d1_reads | d1_writes | do_requests | queue_ops
  day TEXT NOT NULL,                 -- UTC date, YYYY-MM-DD
  used INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (metric, day)
);

-- Which alerts are open, so each change of state is sent once (not every minute).
CREATE TABLE IF NOT EXISTS health_alerts (
  key TEXT PRIMARY KEY,              -- overall | burn | quota
  state TEXT NOT NULL,               -- ok | degraded | down | fast | slow | warn | shed
  since INTEGER NOT NULL,
  last_sent INTEGER
);
