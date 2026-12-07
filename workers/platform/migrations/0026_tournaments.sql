-- Tournaments (workstream: tournaments, ADR 0020). Display data and off-chain scoring state.
-- Money lives in the on-chain Tournament escrow; nothing here decides who is paid. Everything is
-- rebuildable: scores from indexed tickets, chain rows from the program's events.
-- Every table is prefixed `tournament_` so no other workstream collides.

CREATE TABLE IF NOT EXISTS tournaments (
  id TEXT PRIMARY KEY,                 -- slug: daily-2026-12-08, weekly-2026-12-07, ...
  kind TEXT NOT NULL,                  -- daily weekly monthly season final community
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',-- draft open live scoring paid cancelled
  starts_at INTEGER NOT NULL,          -- unix seconds
  ends_at INTEGER NOT NULL,
  register_until INTEGER NOT NULL,
  pool TEXT,                           -- own tournament vault, NULL = the classic vaults
  rules TEXT NOT NULL,                 -- ScoringRules JSON
  rules_hash TEXT,                     -- hex sha256, the on-chain rules_hash
  entry TEXT NOT NULL DEFAULT '{}',    -- EntryRules JSON
  prize_total INTEGER NOT NULL DEFAULT 0, -- play-USDC base units; 0 = points only
  prize_shares TEXT NOT NULL DEFAULT '[]',
  organizer TEXT NOT NULL DEFAULT 'platform', -- 'platform' or the wallet that created it
  community_id TEXT,
  series_id TEXT,
  chain_id INTEGER,                    -- u64 seed of the escrow PDA
  chain_address TEXT,
  funded INTEGER NOT NULL DEFAULT 0,
  root TEXT,                           -- hex Merkle root posted on chain (from the escrow event)
  published_root TEXT,                 -- hex root of the prize tree the script published
  root_sig TEXT,
  claim_deadline INTEGER,
  claims INTEGER NOT NULL DEFAULT 0,
  reclaimed INTEGER NOT NULL DEFAULT 0,
  entrants INTEGER NOT NULL DEFAULT 0,
  -- scoring cursor: rounds closed after (cursor_slot, cursor_round) are not scored yet
  cursor_slot INTEGER NOT NULL DEFAULT 0,
  cursor_round TEXT NOT NULL DEFAULT '',
  cursor_ticket TEXT NOT NULL DEFAULT '', -- inside one round with many tickets: the last ticket read
  scored_at INTEGER,                   -- last time scores changed (shown as "updated")
  score_tick_at INTEGER NOT NULL DEFAULT 0, -- last turn the job gave this tournament (round robin)
  -- end-of-window rescan for tickets indexed late: 0 not yet, 1 running, 2 done (then it closes)
  rescored INTEGER NOT NULL DEFAULT 0,
  held INTEGER NOT NULL DEFAULT 0,     -- title/description held by the content check: author only
  -- closing: 0 running, 1 ranks and stats written, 2 completion events sent, 3 announced
  final_step INTEGER NOT NULL DEFAULT 0,
  final_cursor TEXT NOT NULL DEFAULT '',
  stats TEXT,                          -- participation statistics JSON, written once at close
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tournaments_by_status ON tournaments (status, starts_at);
CREATE INDEX IF NOT EXISTS tournaments_by_community ON tournaments (community_id, status);
CREATE INDEX IF NOT EXISTS tournaments_by_series ON tournaments (series_id);

CREATE TABLE IF NOT EXISTS tournament_entries (
  tournament_id TEXT NOT NULL,
  wallet TEXT NOT NULL,                -- server side only; never sent next to a profile card
  registered_at INTEGER NOT NULL,
  PRIMARY KEY (tournament_id, wallet)
);
CREATE INDEX IF NOT EXISTS tournament_entries_by_wallet ON tournament_entries (wallet, registered_at DESC);

CREATE TABLE IF NOT EXISTS tournament_invites (
  tournament_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  invited_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tournament_id, wallet)
);

-- A wallet's best ticket in one settled round: the incremental unit of scoring.
CREATE TABLE IF NOT EXISTS tournament_round_best (
  tournament_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  round TEXT NOT NULL,
  ticket TEXT NOT NULL,
  correct INTEGER NOT NULL,
  perfect INTEGER NOT NULL,
  points INTEGER NOT NULL,
  at INTEGER NOT NULL,
  slot INTEGER NOT NULL,
  PRIMARY KEY (tournament_id, wallet, round)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS tournament_scores (
  tournament_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  rounds INTEGER NOT NULL DEFAULT 0,
  perfect INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL DEFAULT 0,
  qualified INTEGER NOT NULL DEFAULT 0,
  rank INTEGER NOT NULL DEFAULT 0,     -- ties share a rank, 0 = not ranked
  pos INTEGER NOT NULL DEFAULT 0,      -- strict list order, 1..n
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tournament_id, wallet)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS tournament_scores_by_pos ON tournament_scores (tournament_id, pos);

-- Seasons and finals: qualifiers feed a final, copied once at the close of the last qualifier.
CREATE TABLE IF NOT EXISTS tournament_series (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  final_id TEXT,
  top_n INTEGER NOT NULL DEFAULT 16,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tournament_qualifiers (
  series_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  from_tournament TEXT NOT NULL,
  rank INTEGER NOT NULL,
  PRIMARY KEY (series_id, wallet)      -- one seat per wallet however many qualifiers it won
) WITHOUT ROWID;

-- Prize list as the script published it. `leaf` and `proof` are hex; `wallet` stays server side.
CREATE TABLE IF NOT EXISTS tournament_prizes (
  tournament_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  idx INTEGER NOT NULL,                -- leaf position
  rank INTEGER NOT NULL,
  amount TEXT NOT NULL,                -- base units as a decimal string (u64 may pass 2^53)
  leaf TEXT NOT NULL,
  proof TEXT NOT NULL,                 -- JSON array of hex hashes
  claimed INTEGER NOT NULL DEFAULT 0,
  claim_sig TEXT,
  PRIMARY KEY (tournament_id, wallet)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS tournament_prizes_by_idx ON tournament_prizes (tournament_id, idx);

-- Escrow events from the indexer (funded, root posted, claimed, reclaimed). The id is the event's
-- deterministic id, so a replay changes nothing.
CREATE TABLE IF NOT EXISTS tournament_chain (
  id TEXT PRIMARY KEY,                 -- signature:ixIndex:type
  address TEXT NOT NULL,               -- the Tournament PDA
  type TEXT NOT NULL,                  -- created funded root claimed reclaimed
  wallet TEXT,
  amount INTEGER,
  root TEXT,
  signature TEXT NOT NULL,
  slot INTEGER NOT NULL,
  occurred_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tournament_chain_by_address ON tournament_chain (address, slot);

CREATE TABLE IF NOT EXISTS tournament_announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tournament_id TEXT NOT NULL,
  author TEXT NOT NULL,
  text TEXT NOT NULL,
  held INTEGER NOT NULL DEFAULT 0,            -- held by the content check: author only, nobody notified
  notified INTEGER NOT NULL DEFAULT 0,        -- entrants notified so far
  notify_cursor TEXT NOT NULL DEFAULT '',     -- last wallet notified (paged by the job)
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tournament_announcements_by_t ON tournament_announcements (tournament_id, created_at DESC);
