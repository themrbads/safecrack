-- Public API (workstream: public-api; ADR 0021). Developers, their API keys and daily usage.
-- None of this is chain data: the keys only gate who may read the public routes.

CREATE TABLE IF NOT EXISTS developers (
  wallet TEXT PRIMARY KEY,           -- the signed-in wallet that registered
  name TEXT NOT NULL,
  contact TEXT,                      -- optional, never shown publicly
  accepted_terms_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',   -- active / suspended
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,               -- "key_" + 16 hex, safe to show and log
  developer TEXT NOT NULL,           -- developers.wallet
  name TEXT NOT NULL,
  kind TEXT NOT NULL,                -- live / test (test keys answer from fixtures)
  prefix TEXT NOT NULL,              -- "sk_live_" + the first 8 characters of the secret, for display
  key_hash TEXT NOT NULL UNIQUE,     -- SHA-256 hex of the whole key. The key itself is never stored
  scopes TEXT NOT NULL,              -- JSON array of scopes
  tier TEXT NOT NULL,                -- sandbox / free / partner (partner is set by an admin)
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,              -- rounded to the hour, written from the usage flush, never per call
  revoked_at INTEGER                 -- unix seconds; a time in the future is a rotation grace period
);
CREATE INDEX IF NOT EXISTS api_keys_by_developer ON api_keys (developer, kind);

-- Calls per key, day (UTC, YYYY-MM-DD) and route group. Added to by each isolate's flush
-- (calls = calls + excluded.calls), so two isolates never overwrite each other.
CREATE TABLE IF NOT EXISTS api_usage_daily (
  key_id TEXT NOT NULL,
  day TEXT NOT NULL,
  route_group TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,      -- responses with status 400 or more, throttled ones apart
  throttled INTEGER NOT NULL DEFAULT 0,   -- 429s
  PRIMARY KEY (key_id, day, route_group)
);
CREATE INDEX IF NOT EXISTS api_usage_by_day ON api_usage_daily (day);
