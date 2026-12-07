-- Teams (workstream: teams, ADR 0033). Off-chain and no money: nothing here decides who is paid.
-- D1 is the source of truth for rosters; scores are a read model rebuilt from indexed tickets.

CREATE TABLE team_teams (
  id TEXT PRIMARY KEY,                       -- 10 random [a-z0-9]: also the chat room ref and scope id
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,             -- look-alike key: "Red Foxes" and "r3d_f0xes" collide
  tag TEXT NOT NULL,
  colour TEXT NOT NULL,
  emblem TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  captain TEXT NOT NULL,
  created_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'held', 'disbanded')),
  member_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  disbanded_at INTEGER,
  removed_at INTEGER,                         -- moderation takedown (restore clears it)
  board_dirty_at INTEGER NOT NULL DEFAULT 0,  -- a new round was scored for the team ...
  board_built_at INTEGER NOT NULL DEFAULT 0   -- ... since the member board was last rebuilt
);
CREATE INDEX idx_team_teams_created_by ON team_teams (created_by, created_at);
CREATE INDEX idx_team_teams_captain ON team_teams (captain) WHERE status <> 'disbanded';

CREATE TABLE team_members (
  team_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('captain', 'officer', 'member')),
  status TEXT NOT NULL CHECK (status IN ('active', 'left', 'removed')),
  joined_at INTEGER NOT NULL,
  left_at INTEGER,
  invited_by TEXT,
  PRIMARY KEY (team_id, wallet)
);
CREATE INDEX idx_team_members_wallet ON team_members (wallet, status);
CREATE INDEX idx_team_members_roster ON team_members (team_id, status, joined_at);

-- Handle invites (wallet set, code NULL) and link invites (code set, wallet NULL).
CREATE TABLE team_invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id TEXT NOT NULL,
  code TEXT UNIQUE,
  wallet TEXT,
  created_by TEXT NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_team_invites_team ON team_invites (team_id, created_at);
CREATE INDEX idx_team_invites_wallet ON team_invites (wallet, expires_at) WHERE wallet IS NOT NULL;

-- Rounds the teams job has scored (so a cut-off tick resumes where it stopped).
CREATE TABLE team_rounds_done (
  round TEXT PRIMARY KEY,
  lock_ts INTEGER NOT NULL,
  closed_at INTEGER NOT NULL,
  processed_at INTEGER NOT NULL,
  counted INTEGER NOT NULL DEFAULT 1        -- 0 = seen but not scored (not the main pool, or too small a vault)
);
CREATE INDEX idx_team_rounds_done_lock ON team_rounds_done (lock_ts);

-- One row per team per scored round in which a member played: the team's round score as
-- sum_top / k (k = roster size at the lock). played = members with a counting ticket.
CREATE TABLE team_round_scores (
  team_id TEXT NOT NULL,
  round TEXT NOT NULL,
  lock_ts INTEGER NOT NULL,
  sum_top INTEGER NOT NULL,
  k INTEGER NOT NULL,
  played INTEGER NOT NULL,
  PRIMARY KEY (team_id, round)
);
CREATE INDEX idx_team_round_scores_time ON team_round_scores (team_id, lock_ts);

-- Per team per UTC day, added to as each round is scored (so the windows are sums of few rows).
CREATE TABLE team_daily (
  team_id TEXT NOT NULL,
  day INTEGER NOT NULL,                      -- unix seconds at 00:00 UTC
  rounds INTEGER NOT NULL,                   -- rounds in which 3 or more members played
  correct INTEGER NOT NULL,                  -- sum of counted member scores
  total INTEGER NOT NULL,                    -- counted slots x 5 calls
  PRIMARY KEY (team_id, day)
);

-- Rollup per team and window ('7d' | 'all'). rank_score is the Wilson lower bound.
CREATE TABLE team_stats (
  team_id TEXT NOT NULL,
  win TEXT NOT NULL CHECK (win IN ('7d', 'all')),
  rounds INTEGER NOT NULL,                   -- rounds in which 3 or more members played
  correct INTEGER NOT NULL,
  total INTEGER NOT NULL,
  rank_score REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (team_id, win)
);
CREATE INDEX idx_team_stats_rank ON team_stats (win, rank_score DESC);

CREATE TABLE team_matches (
  id TEXT PRIMARY KEY,
  a_team TEXT NOT NULL,                      -- the proposing team
  b_team TEXT NOT NULL,
  rounds INTEGER NOT NULL CHECK (rounds IN (5, 10)),
  starts_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('proposed', 'accepted', 'live', 'final', 'declined', 'cancelled')),
  a_milli INTEGER NOT NULL DEFAULT 0,        -- totals in thousandths of a point, frozen when final
  b_milli INTEGER NOT NULL DEFAULT 0,
  rounds_done INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  decided_at INTEGER,
  finished_at INTEGER,
  a_notified_at INTEGER,                     -- when the result was posted in each team's chat (null = still to do)
  b_notified_at INTEGER
);
CREATE INDEX idx_team_matches_a ON team_matches (a_team, status);
CREATE INDEX idx_team_matches_b ON team_matches (b_team, status);
CREATE INDEX idx_team_matches_open ON team_matches (status, starts_at);

-- Team history: created, matches, milestones and badges (pruned to the newest 100 per team).
CREATE TABLE team_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  ref TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_team_history_team ON team_history (team_id, id DESC);
CREATE UNIQUE INDEX idx_team_history_ref ON team_history (team_id, kind, ref) WHERE ref IS NOT NULL;

-- Small cursors for the job (hourly rollup page, last tick).
CREATE TABLE team_cursor (
  name TEXT PRIMARY KEY,
  value TEXT,
  updated_at INTEGER NOT NULL
);
