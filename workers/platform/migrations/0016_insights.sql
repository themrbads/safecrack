-- Crowd insights (workstream: insights). Every table here is derived from the indexer's read model
-- (rounds, tickets, price_snapshots) by the `insights.crowd` job in src/jobs.ts, so it can be
-- dropped and rebuilt at any time. Rows are recomputed from source rows, never incremented, and
-- an upsert only writes when a value changes (D1 bills matched rows as writes).
-- Leg masks: bit i is leg i (call i + 1), the same convention as tickets.picks.

-- One row per round: the final (or current, while open) crowd split and how the majority did.
CREATE TABLE IF NOT EXISTS round_crowd (
  round TEXT PRIMARY KEY,            -- Round address
  pool TEXT NOT NULL,
  round_id INTEGER,
  mode TEXT NOT NULL DEFAULT 'classic',
  state INTEGER NOT NULL,            -- 0 open, 1 settled, 2 void (copied from rounds)
  lock_ts INTEGER,                   -- NULL or 0 while the indexer doesn't know it yet
  day TEXT,                          -- UTC day of lock_ts, YYYY-MM-DD
  tickets INTEGER NOT NULL,
  yes TEXT NOT NULL,                 -- JSON [5]: tickets that called yes on each leg
  majority_mask INTEGER NOT NULL,    -- bit set: more yes than no on that leg
  decided_mask INTEGER NOT NULL,     -- bit set: the leg had tickets and no 50/50 tie
  consensus_mask INTEGER NOT NULL,   -- bit set: at least 70% of tickets agreed on that leg
  result_mask INTEGER,               -- NULL until settled with a result
  majority_right INTEGER,            -- decided legs the majority got right (NULL until settled)
  crowd_wrong INTEGER,               -- 1 when the majority missed at least one decided leg
  move_bps TEXT,                     -- JSON [feed]: signed price move start -> end in bps
  market TEXT,                       -- calm / normal / wild (packages/shared stats marketCondition)
  closed_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS round_crowd_by_lock ON round_crowd (lock_ts, round);
CREATE INDEX IF NOT EXISTS round_crowd_by_day ON round_crowd (day);
-- /rounds/:id by numeric id; history filtered by pool; "is anything in this range still open?"
CREATE INDEX IF NOT EXISTS round_crowd_by_round_id ON round_crowd (round_id, pool);
CREATE INDEX IF NOT EXISTS round_crowd_by_pool_lock ON round_crowd (pool, lock_ts);
CREATE INDEX IF NOT EXISTS round_crowd_by_state_lock ON round_crowd (state, lock_ts);
CREATE INDEX IF NOT EXISTS round_crowd_by_crowd_lock ON round_crowd (crowd_wrong, lock_ts);

-- Tickets per 2-minute bucket before lock (not cumulative: a new ticket rewrites one row).
-- bucket = minutes before lock rounded up to an even number, capped at 30; 0 = at lock or later.
CREATE TABLE IF NOT EXISTS crowd_buckets (
  round TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  tickets INTEGER NOT NULL,
  yes TEXT NOT NULL,                 -- JSON [5]
  PRIMARY KEY (round, bucket)
);

-- Daily crowd record per asset and vault mode. asset: SOL, BTC, pair (SOL against BTC), other or ALL.
CREATE TABLE IF NOT EXISTS crowd_daily (
  day TEXT NOT NULL,
  asset TEXT NOT NULL,
  mode TEXT NOT NULL,
  rounds INTEGER NOT NULL,           -- settled rounds with at least one ticket
  calls INTEGER NOT NULL,            -- decided legs (ties and empty legs don't count)
  majority_right INTEGER NOT NULL,
  consensus_calls INTEGER NOT NULL,  -- legs where 70%+ agreed
  consensus_right INTEGER NOT NULL,
  ties INTEGER NOT NULL,             -- legs with tickets split exactly 50/50
  tickets INTEGER NOT NULL,
  perfect INTEGER NOT NULL,          -- rounds where the majority got every decided leg right
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day, asset, mode)
);

-- Finished export pages for date ranges that can no longer change (see ADR 0008), so repeated
-- downloads of the same big range cost one row read instead of thousands.
CREATE TABLE IF NOT EXISTS export_cache (
  key TEXT PRIMARY KEY,              -- SHA-256 of the normalised request
  etag TEXT NOT NULL,
  content_type TEXT NOT NULL,
  body TEXT NOT NULL,
  rows INTEGER NOT NULL,
  next TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS export_cache_by_created ON export_cache (created_at);
