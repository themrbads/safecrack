-- Community challenges (spectator-events, ADR 0025). Off-chain app data: who plays on which side
-- and how they score, read from the indexer's rounds and tickets. Nothing here moves money.

CREATE TABLE IF NOT EXISTS cc_challenges (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,
  title         TEXT NOT NULL,
  host_community TEXT NOT NULL,
  created_by    TEXT NOT NULL,
  status        TEXT NOT NULL,            -- invited | live | final | cancelled
  days          INTEGER NOT NULL,
  starts_at     INTEGER NOT NULL,
  ends_at       INTEGER NOT NULL,
  cursor        TEXT NOT NULL DEFAULT '', -- last tracked round (lock_ts:address), resume point
  tracked_at    INTEGER NOT NULL DEFAULT 0,
  winner        TEXT,                     -- winning side, null while live or on a tie
  tie           INTEGER NOT NULL DEFAULT 0,
  finalized_at  INTEGER,
  announced_at  INTEGER,                  -- the result message was posted (once)
  event_cursor  TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cc_challenges_host ON cc_challenges (host_community, created_at);
CREATE INDEX IF NOT EXISTS cc_challenges_status ON cc_challenges (status, ends_at);

CREATE TABLE IF NOT EXISTS cc_sides (
  challenge     TEXT NOT NULL,
  side          TEXT NOT NULL,            -- a | b
  community_id  TEXT NOT NULL,
  camp          TEXT,                     -- SOL | BTC for camp challenges
  invite        TEXT NOT NULL,            -- accepted | invited | declined | expired
  invited_by    TEXT,
  accepted_by   TEXT,
  invite_expires_at INTEGER,
  answered_at   INTEGER,
  announced_at  INTEGER,
  PRIMARY KEY (challenge, side)
);
CREATE INDEX IF NOT EXISTS cc_sides_community ON cc_sides (community_id, invite);

CREATE TABLE IF NOT EXISTS cc_participants (
  challenge     TEXT NOT NULL,
  wallet        TEXT NOT NULL,
  side          TEXT NOT NULL,
  joined_at     INTEGER NOT NULL,
  rounds        INTEGER NOT NULL DEFAULT 0,
  correct       INTEGER NOT NULL DEFAULT 0,
  calls         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (challenge, wallet)
);
CREATE INDEX IF NOT EXISTS cc_participants_wallet ON cc_participants (wallet);
CREATE INDEX IF NOT EXISTS cc_participants_side ON cc_participants (challenge, side);

CREATE TABLE IF NOT EXISTS cc_standings (
  challenge     TEXT NOT NULL,
  side          TEXT NOT NULL,
  score         REAL,
  joined        INTEGER NOT NULL DEFAULT 0,
  qualifying    INTEGER NOT NULL DEFAULT 0,
  ranked        INTEGER NOT NULL DEFAULT 0,
  rank          INTEGER,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (challenge, side)
);
