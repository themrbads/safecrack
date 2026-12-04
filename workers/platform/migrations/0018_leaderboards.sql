-- Leaderboards (workstream: leaderboards). ADR 0011, research notes
-- docs/research/ranking-small-samples.md, leaderboard-architecture-d1.md, anti-cheat-sybil.md.
--
-- Every row here is derived from the indexer's read model (tickets, rounds) plus off-chain
-- signals (faucet network buckets), so the boards can be thrown away and rebuilt.
-- Boards are display only: nothing here ever decides a payout.

-- Top 200 rows per (scope, period, metric). scope = global | community:<id> | tournament:<id> |
-- team:<id>. period_key = day:YYYY-MM-DD | week:YYYY-MM-DD (Monday) | month:YYYY-MM | all.
-- There is no stored rank: a rank is the number of rows ahead in the order of
-- idx_board_entries_order, counted at read time, so one player moving never rewrites the rows
-- below them.
CREATE TABLE IF NOT EXISTS board_entries (
  scope TEXT NOT NULL,
  period_key TEXT NOT NULL,
  metric TEXT NOT NULL,             -- accuracy | perfect | correct | volume | streak | improved | tailed
  wallet TEXT NOT NULL,
  score REAL NOT NULL,              -- what the board sorts on (Wilson bound, a count, a delta)
  last_slot INTEGER NOT NULL DEFAULT 0, -- slot of the last counted ticket (third tie-break)
  calls INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  tickets INTEGER NOT NULL,
  perfect INTEGER NOT NULL,
  streak INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (scope, period_key, metric, wallet)
);
CREATE INDEX IF NOT EXISTS idx_board_entries_order
  ON board_entries (scope, period_key, metric, score DESC, tickets DESC, last_slot, wallet);

-- One row per wallet per UTC day: what that wallet's counted tickets in vaults settled that day
-- add up to. Week, month, all-time and member-scope boards are built from these rows, never from
-- tickets. vaults/lead/trail/best describe the day's run of "hit" vaults (3+ right) so streaks
-- can be joined across days: lead = run at the start, trail = run at the end, best = longest.
CREATE TABLE IF NOT EXISTS board_daily (
  wallet TEXT NOT NULL,
  day TEXT NOT NULL,                -- YYYY-MM-DD (UTC) of the vault's settle time
  tickets INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  perfect INTEGER NOT NULL,
  last_slot INTEGER NOT NULL,
  vaults INTEGER NOT NULL,
  lead INTEGER NOT NULL,
  trail INTEGER NOT NULL,
  best INTEGER NOT NULL,
  PRIMARY KEY (wallet, day)
);
CREATE INDEX IF NOT EXISTS idx_board_daily_day ON board_daily (day, wallet);

-- Which days have been read from tickets into board_daily (and when), so a week, month or
-- all-time board is only built once every settled day in it is in.
CREATE TABLE IF NOT EXISTS board_days (
  day TEXT PRIMARY KEY,
  refreshed_at INTEGER NOT NULL
);

-- Tails that count for the poster's "tailed" score: the poster held the same picks in that vault
-- and entered first (chain-v2's mirror rule). One row per tailer and poster per day.
CREATE TABLE IF NOT EXISTS board_tails (
  poster TEXT NOT NULL,
  tailer TEXT NOT NULL,
  day TEXT NOT NULL,
  PRIMARY KEY (poster, tailer, day)
);
CREATE INDEX IF NOT EXISTS idx_board_tails_day ON board_tails (day);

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
  reason TEXT NOT NULL,             -- faucet_network | single_poster
  evidence TEXT NOT NULL,           -- JSON
  status TEXT NOT NULL DEFAULT 'open', -- open | confirmed | cleared
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by TEXT,
  appeal_note TEXT,                 -- the tailer's reply (POST /leaderboards/flags/:id/appeal)
  appealed_at INTEGER,
  UNIQUE (wallet, related, reason)
);
CREATE INDEX IF NOT EXISTS idx_board_flags_wallet ON board_flags (wallet);
CREATE INDEX IF NOT EXISTS idx_board_flags_status ON board_flags (status, created_at);

-- Faucet claims by network: HMAC(NONCE_SECRET, /24 or /48 prefix), never the IP. Mobile carriers
-- put many people behind one address (CGNAT), so a shared bucket alone is never a link; it only
-- counts together with a tail between the two wallets, both claiming within 7 days of each
-- other. The latest claim day is kept; rows older than 14 days are pruned by the job.
CREATE TABLE IF NOT EXISTS faucet_buckets (
  bucket TEXT NOT NULL,
  wallet TEXT NOT NULL,
  day TEXT NOT NULL,                -- YYYY-MM-DD (UTC) of the wallet's latest claim from it
  PRIMARY KEY (bucket, wallet)
);
CREATE INDEX IF NOT EXISTS idx_faucet_buckets_wallet ON faucet_buckets (wallet);
CREATE INDEX IF NOT EXISTS idx_faucet_buckets_day ON faucet_buckets (day);

-- The job's place in the indexer's change feed (indexed_txs rowid), like the stats rollup's.
CREATE TABLE IF NOT EXISTS board_cursor (
  name TEXT PRIMARY KEY,
  last_rowid INTEGER NOT NULL,
  last_signature TEXT,
  updated_at INTEGER NOT NULL
);

-- opt-outs: the few wallets with hide_from_boards = 1 (profiles is migration 0007), so the
-- hidden list and its change signature never scan the table.
CREATE INDEX IF NOT EXISTS idx_profiles_hidden ON profiles (wallet) WHERE hide_from_boards = 1;

-- Lookups on the indexer's tables: settled vaults by time (a day's refresh), the change feed
-- (closed_sig, entry_sig; same names as profiles-stats so whichever lands first creates them),
-- and tails by poster.
CREATE INDEX IF NOT EXISTS idx_rounds_state_closed ON rounds (state, closed_at);
CREATE INDEX IF NOT EXISTS idx_rounds_closed_sig ON rounds (closed_sig);
CREATE INDEX IF NOT EXISTS idx_tickets_entry_sig ON tickets (entry_sig);
CREATE INDEX IF NOT EXISTS idx_tickets_poster ON tickets (poster) WHERE poster IS NOT NULL;
