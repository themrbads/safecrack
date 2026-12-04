-- Leaderboards (workstream: leaderboards). ADR 0011, research notes
-- docs/research/ranking-small-samples.md, leaderboard-architecture-d1.md, anti-cheat-sybil.md.
--
-- Every row here is derived from the indexer's read model (tickets, rounds) plus off-chain
-- signals (faucet network buckets, wallet links), so the boards can be thrown away and rebuilt.
-- Boards are display only: nothing here ever decides a payout.

-- Top 200 rows per (scope, period, metric). scope = global | community:<id> | tournament:<id> |
-- team:<id>. period_key = day:YYYY-MM-DD | week:YYYY-MM-DD (Monday) | month:YYYY-MM | all.
CREATE TABLE IF NOT EXISTS board_entries (
  scope TEXT NOT NULL,
  period_key TEXT NOT NULL,
  metric TEXT NOT NULL,             -- accuracy | perfect | correct | volume | streak | improved | tailed
  wallet TEXT NOT NULL,
  score REAL NOT NULL,              -- what the board sorts on (Wilson bound, a count, a delta)
  rank INTEGER NOT NULL,            -- 1-based, no ties (tie-breaks in src/leaderboards/ranking.ts)
  calls INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  tickets INTEGER NOT NULL,
  perfect INTEGER NOT NULL,
  streak INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (scope, period_key, metric, wallet)
);
CREATE INDEX IF NOT EXISTS idx_board_entries_rank ON board_entries (scope, period_key, metric, rank);

-- One row per board: when it was computed, whether newer chain data is waiting (dirty), and the
-- scope's participation and accuracy totals (F5.4.08, F5.4.09).
CREATE TABLE IF NOT EXISTS board_meta (
  scope TEXT NOT NULL,
  period_key TEXT NOT NULL,
  computed_at INTEGER,              -- NULL until the first rebuild
  row_count INTEGER NOT NULL DEFAULT 0,
  players INTEGER NOT NULL DEFAULT 0,    -- wallets with a settled ticket in the period
  eligible INTEGER NOT NULL DEFAULT 0,   -- of those, with at least the minimum calls
  tickets INTEGER NOT NULL DEFAULT 0,
  calls INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  cutoffs TEXT NOT NULL DEFAULT '{}',    -- JSON {metric: score of the last stored row}
  dirty INTEGER NOT NULL DEFAULT 0,
  dirty_since INTEGER,              -- first unprocessed change (for the "stale" label)
  marked_at INTEGER,                -- latest change; a rebuild that started before it stays dirty
  PRIMARY KEY (scope, period_key)
);
CREATE INDEX IF NOT EXISTS idx_board_meta_dirty ON board_meta (dirty, dirty_since) WHERE dirty = 1;

-- Wash-tail and sybil review list. A row excludes `wallet`'s tails of `related` from rank (the
-- tickets stay in stats) until an admin clears it. No automatic bans.
CREATE TABLE IF NOT EXISTS board_flags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet TEXT NOT NULL,             -- the tailer
  related TEXT NOT NULL,            -- the poster it is linked to
  reason TEXT NOT NULL,             -- burner_link | faucet_network | single_poster
  evidence TEXT NOT NULL,           -- JSON
  status TEXT NOT NULL DEFAULT 'open', -- open | confirmed | cleared
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by TEXT,
  UNIQUE (wallet, related, reason)
);
CREATE INDEX IF NOT EXISTS idx_board_flags_status ON board_flags (status, created_at);

-- Pairs of wallets known to belong to one player. a < b. Filled by a verified burner link
-- (both keys signed the same statement) once an endpoint stores them; read by the flag pass.
CREATE TABLE IF NOT EXISTS wallet_links (
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  source TEXT NOT NULL,             -- burner
  evidence TEXT NOT NULL,           -- JSON (message and both signatures)
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b, source)
);
CREATE INDEX IF NOT EXISTS idx_wallet_links_b ON wallet_links (b);

-- Faucet claims by network bucket: HMAC(NONCE_SECRET, /24 or /48 prefix + day), never the IP.
-- Mobile carriers put many people behind one address (CGNAT), so a shared bucket alone is never
-- a link; it only counts together with a tail between the two wallets.
CREATE TABLE IF NOT EXISTS faucet_buckets (
  bucket TEXT NOT NULL,
  wallet TEXT NOT NULL,
  day TEXT NOT NULL,                -- YYYY-MM-DD (UTC)
  PRIMARY KEY (bucket, wallet)
);
CREATE INDEX IF NOT EXISTS idx_faucet_buckets_wallet ON faucet_buckets (wallet);

-- The job's place in the indexer's change feed (indexed_txs rowid), like the stats rollup's.
CREATE TABLE IF NOT EXISTS board_cursor (
  name TEXT PRIMARY KEY,
  last_rowid INTEGER NOT NULL,
  last_signature TEXT,
  updated_at INTEGER NOT NULL
);

-- Lookups on the indexer's tables: settled vaults by time (period aggregates), the change feed
-- (closed_sig, entry_sig; same names as profiles-stats so whichever lands first creates them),
-- and tails by poster.
CREATE INDEX IF NOT EXISTS idx_rounds_state_closed ON rounds (state, closed_at);
CREATE INDEX IF NOT EXISTS idx_rounds_closed_sig ON rounds (closed_sig);
CREATE INDEX IF NOT EXISTS idx_tickets_entry_sig ON tickets (entry_sig);
CREATE INDEX IF NOT EXISTS idx_tickets_poster ON tickets (poster) WHERE poster IS NOT NULL;
