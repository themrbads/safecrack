-- vault-modes: the registry of special vaults (roadmap 3.1). One row per mode pool; a pool with
-- no row is a classic vault. Conventions (ADR 0002): snake_case, unix seconds, base58 TEXT.
-- Off-chain display data only: payouts are the program's, per pool (ADR 0012).
CREATE TABLE vault_modes (
  pool TEXT PRIMARY KEY,                  -- Pool account address; one mode per pool, never two
  mode TEXT NOT NULL,                     -- packages/shared/src/modes.ts MODE_IDS (not classic)
  title TEXT NOT NULL,                    -- plain text, max 40
  theme TEXT NOT NULL DEFAULT '{}',       -- JSON {accent?, tagline?}: a design-token name and copy
  schedule TEXT NOT NULL DEFAULT '{"type":"always"}', -- JSON, UTC (modeWindow in modes.ts)
  starts_at INTEGER,                      -- NULL = no start bound
  ends_at INTEGER,                        -- NULL = no end; the crank opens no round locking after it
  owner TEXT,                             -- community owner wallet
  tag TEXT,                               -- community id or tournament id
  sponsor_wallet TEXT,                    -- claimed sponsor; shown only with an indexed PotFunded
  sponsor_name TEXT,
  sponsor_url TEXT,                       -- https only
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live', 'ended')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX vault_modes_by_status ON vault_modes (status, starts_at);
CREATE INDEX vault_modes_by_tag ON vault_modes (tag) WHERE tag IS NOT NULL;

-- Sponsor proof lookups: PotFunded events of one pool.
CREATE INDEX IF NOT EXISTS chain_events_by_type_pool ON chain_events (type, pool);
