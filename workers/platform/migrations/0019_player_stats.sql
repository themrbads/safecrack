-- Player statistics (workstream: profiles-stats). Research note docs/research/player-statistics.md.
-- The profiles table itself is migration 0007.
--
-- Everything here is derived from the indexer's read model (tickets, rounds, pools,
-- price_snapshots) by the `stats-rollup` cron job, and can be thrown away and rebuilt
-- (POST /api/v1/internal/profiles/rebuild).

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
  created_at INTEGER NOT NULL,
  disabled_mask INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_stats_tickets_wallet_lock ON stats_tickets (wallet, lock_ts, round, ticket);

-- Count, source position and queue state for each vault. Pending 1 waits for metadata.
-- Pending 2 has bounded ticket pages left to scan, including historical vaults.
CREATE TABLE IF NOT EXISTS stats_rounds (
  round TEXT PRIMARY KEY,
  tickets INTEGER NOT NULL,
  pending INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  last_ticket_rowid INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_stats_rounds_pending
  ON stats_rounds (pending, updated_at, round) WHERE pending > 0;

-- A late fact starts a staged, keyset-paged fold. The published row stays intact until completion.
CREATE TABLE IF NOT EXISTS stats_refolds (
  wallet TEXT PRIMARY KEY,
  last_lock INTEGER,
  last_round TEXT,
  totals TEXT,
  version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stats_refolds_next ON stats_refolds (updated_at, wallet);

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
