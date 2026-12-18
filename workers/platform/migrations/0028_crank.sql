-- Owned by workstream: crank-cloudflare (ADR 0022). Written only by the safecrack-crank Worker, which
-- binds this same database. Nothing here is money or truth: the chain is. These tables say what the
-- crank planned and sent, so shadow runs can be compared with the Railway crank and /status can answer.

-- One row per lock name ("crank"). Compare-and-swap on `epoch`: a second loop sees a live lease and exits.
CREATE TABLE IF NOT EXISTS crank_lease (
  name TEXT PRIMARY KEY,
  holder TEXT NOT NULL,             -- random id of the loop instance that holds it
  epoch INTEGER NOT NULL,           -- +1 each time the lease changes hands
  expires_at INTEGER NOT NULL       -- unix seconds
);

-- Every transaction the crank tried in live mode (and what happened to it).
CREATE TABLE IF NOT EXISTS crank_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action_key TEXT NOT NULL,         -- crank-plan.ts actionKey()
  action TEXT NOT NULL,             -- open_round / record_price / settle / void_round / claim
  pool TEXT NOT NULL,
  round TEXT,                       -- Round account address (NULL for open_round)
  round_id INTEGER,
  status TEXT NOT NULL,             -- sent / confirmed / skipped / failed
  signature TEXT,                   -- public chain data
  attempts INTEGER NOT NULL DEFAULT 1,
  error_code TEXT,                  -- a short code, never a message with secrets
  source TEXT NOT NULL,             -- loop / workflow / sweep
  epoch INTEGER,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS crank_runs_by_time ON crank_runs (started_at DESC);
CREATE INDEX IF NOT EXISTS crank_runs_by_key ON crank_runs (action_key, started_at DESC);
CREATE INDEX IF NOT EXISTS crank_runs_by_signature ON crank_runs (signature) WHERE signature IS NOT NULL;

-- What the planner wanted to do, first time it wanted it. Shadow mode writes it; the parity script
-- fills matched_sig / matched_at from the chain.
CREATE TABLE IF NOT EXISTS crank_shadow_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action_key TEXT NOT NULL UNIQUE,
  action TEXT NOT NULL,
  pool TEXT NOT NULL,
  round TEXT,
  round_id INTEGER,
  detail TEXT,                      -- JSON: phase, ticket count, lock time
  planned_at INTEGER NOT NULL,      -- unix seconds
  matched_sig TEXT,
  matched_at INTEGER
);
CREATE INDEX IF NOT EXISTS crank_shadow_by_time ON crank_shadow_log (planned_at DESC);

-- Small key/value state for /status (last tick, endpoint counters, ops balance). Rewritten, not appended.
CREATE TABLE IF NOT EXISTS crank_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
