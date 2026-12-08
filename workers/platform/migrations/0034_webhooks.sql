-- Webhooks (workstream: sdk-webhooks; ADR 0028). Where a developer wants events sent, and a log
-- of each delivery. Nothing secret is stored: an endpoint's signing secret is derived from
-- WEBHOOK_MASTER_SECRET, the endpoint id and `secret_version` (packages/shared/src/webhooks.ts).

CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id TEXT PRIMARY KEY,                 -- "we_" + 16 hex, safe to show and log
  developer TEXT NOT NULL,             -- developers.wallet
  url TEXT NOT NULL,                   -- https only, see src/webhooks/ssrf.ts
  events TEXT NOT NULL,                -- JSON array, a subset of WEBHOOK_EVENT_TYPES
  description TEXT,
  secret_version INTEGER NOT NULL DEFAULT 1,
  previous_secret_until INTEGER,       -- unix s: until then version-1 also signs (rotation grace)
  active INTEGER NOT NULL DEFAULT 1,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  first_failure_at INTEGER,            -- start of the current run of failures, null when healthy
  disabled_at INTEGER,
  disabled_reason TEXT,                -- gone / failing / developer
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS webhook_endpoints_by_developer ON webhook_endpoints (developer);
-- Fan-out reads "every active endpoint" through a 30 s isolate cache.
CREATE INDEX IF NOT EXISTS webhook_endpoints_active ON webhook_endpoints (active);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,                 -- "dl_" + 16 hex
  endpoint_id TEXT NOT NULL,
  event_id TEXT NOT NULL,              -- the envelope id: "signature:ixIndex:type" for chain events
  event_type TEXT NOT NULL,
  status TEXT NOT NULL,                -- pending / ok / retrying / dead
  attempts INTEGER NOT NULL DEFAULT 0,
  last_status INTEGER,                 -- HTTP status of the last attempt, null if none connected
  last_error TEXT,                     -- a short error class ("timeout", "redirect", "http 500"), never a body
  reason TEXT,                         -- why a dead delivery is dead (retries / budget / gone / ...)
  next_at INTEGER,                     -- unix s of the next attempt while retrying
  body TEXT NOT NULL,                  -- the exact JSON sent (public data only), so every attempt matches
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (endpoint_id, event_id)       -- fan-out is INSERT ... DO NOTHING, so a replayed event sends nothing
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_by_endpoint ON webhook_deliveries (endpoint_id, created_at DESC);
CREATE INDEX IF NOT EXISTS webhook_deliveries_by_status ON webhook_deliveries (status, created_at);
