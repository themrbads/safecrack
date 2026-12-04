-- Profiles and player statistics (workstream: profiles-stats). ADR 0010, research notes
-- docs/research/player-statistics.md and profile-privacy-public-chains.md.
--
-- profiles is off-chain app data the player edits. Everything else here is derived from the
-- indexer's read model (tickets, rounds, pools, price_snapshots) by the `stats-rollup` cron job,
-- and can be thrown away and rebuilt (POST /api/v1/internal/profiles/rebuild).

CREATE TABLE IF NOT EXISTS profiles (
  wallet TEXT PRIMARY KEY,
  handle TEXT UNIQUE,                         -- lowercase a-z 0-9 _, 3..20; NULL until claimed
  display_name TEXT,                          -- plain text, up to 32 chars
  bio TEXT,                                   -- plain text, up to 160 chars
  avatar TEXT NOT NULL DEFAULT 'ring-0',      -- preset id (ADR 0010: no uploads yet)
  wallet_visibility TEXT NOT NULL DEFAULT 'public',  -- public | hidden
  profile_visibility TEXT NOT NULL DEFAULT 'public', -- public | private
  hide_from_boards INTEGER NOT NULL DEFAULT 0,       -- read by leaderboards
  handle_changed_at INTEGER,                  -- last handle claim or change (once a week)
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One row per settled or voided ticket the rollup has counted. Its primary key is what makes a
-- second run a no-op: the rollup inserts with a plain INSERT, so a duplicate aborts the batch.
CREATE TABLE IF NOT EXISTS stats_tickets (
  ticket TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  round TEXT NOT NULL,
  pool TEXT NOT NULL,
  mode TEXT NOT NULL,
  lock_ts INTEGER NOT NULL,
  settled_at INTEGER NOT NULL,
  void INTEGER NOT NULL,
  picks INTEGER NOT NULL,
  result_mask INTEGER,                        -- NULL for voided vaults
  assets TEXT NOT NULL,                       -- comma list, one per leg: SOL,BTC,pair,SOL,BTC
  condition TEXT,                             -- calm | normal | wild | NULL
  payout INTEGER NOT NULL,                    -- owner payout, base units
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stats_tickets_wallet_lock ON stats_tickets (wallet, lock_ts);

-- Tickets counted per vault, so the catch-up pass can spot vaults with tickets still missing.
-- pending = 1: the vault closed but couldn't be counted yet (its pool, lock time or result isn't
-- indexed yet, e.g. mid-backfill); the catch-up pass retries it.
CREATE TABLE IF NOT EXISTS stats_rounds (
  round TEXT PRIMARY KEY,
  tickets INTEGER NOT NULL,
  pending INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stats_rounds_pending ON stats_rounds (pending) WHERE pending = 1;

-- The rollup's place in the indexer's change feed: the last indexed_txs rowid it read, plus that
-- row's signature (if it no longer matches, the read model was reset and stats rebuild).
CREATE TABLE IF NOT EXISTS stats_cursor (
  name TEXT PRIMARY KEY,
  last_rowid INTEGER NOT NULL,
  last_signature TEXT,
  updated_at INTEGER NOT NULL
);

-- Totals per wallet. Plain columns for what other workstreams sort or filter on (leaderboards,
-- progression); `totals` holds the whole PlayerTotals (packages/shared/src/stats.ts) and
-- `summary` the ready-made JSON the stats route serves, so a read is one row.
CREATE TABLE IF NOT EXISTS player_stats (
  wallet TEXT PRIMARY KEY,
  vaults INTEGER NOT NULL,
  tickets INTEGER NOT NULL,
  voided INTEGER NOT NULL,
  calls INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  perfect INTEGER NOT NULL,
  sol_calls INTEGER NOT NULL,
  sol_correct INTEGER NOT NULL,
  btc_calls INTEGER NOT NULL,
  btc_correct INTEGER NOT NULL,
  yes_calls INTEGER NOT NULL,
  no_calls INTEGER NOT NULL,
  current_streak INTEGER NOT NULL,
  best_streak INTEGER NOT NULL,
  best_round TEXT,
  best_score INTEGER,
  payout INTEGER NOT NULL,
  first_played_at INTEGER,
  last_played_at INTEGER,
  totals TEXT NOT NULL,
  summary TEXT NOT NULL,
  version INTEGER NOT NULL,                   -- +1 per write; guards against two writers
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_player_stats_last_played_at ON player_stats (last_played_at);

-- Per wallet per UTC day, for charts.
CREATE TABLE IF NOT EXISTS player_stats_daily (
  wallet TEXT NOT NULL,
  day TEXT NOT NULL,                          -- YYYY-MM-DD (UTC)
  tickets INTEGER NOT NULL,
  calls INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (wallet, day)
);

-- A write that must abort its whole batch inserts a 1 here (CHECK fails). Never holds rows.
CREATE TABLE IF NOT EXISTS stats_guard (
  failed INTEGER NOT NULL CHECK (failed = 0)
);

-- Lookups the rollup's change feed needs on the indexer's tables (indexed_txs rowid order ->
-- the vaults and tickets each new transaction touched).
CREATE INDEX IF NOT EXISTS idx_rounds_closed_sig ON rounds (closed_sig);
CREATE INDEX IF NOT EXISTS idx_tickets_entry_sig ON tickets (entry_sig);
