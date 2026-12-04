-- Player profiles (workstream: profiles-stats). ADR 0010 (handle rules, avatar presets) and
-- docs/research/profile-privacy-public-chains.md.
--
-- Off-chain app data the player edits after signing in. A row is created lazily on first use;
-- a wallet without one shows the defaults below. Nothing here decides who gets paid.

CREATE TABLE IF NOT EXISTS profiles (
  wallet TEXT PRIMARY KEY,
  handle TEXT UNIQUE,                         -- lowercase a-z 0-9 _, 3..20; NULL until claimed
  handle_key TEXT UNIQUE,                     -- handleKey(handle): her1s and heris can't both exist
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

-- A released handle is held for its previous owner for 30 days (HANDLE_RELEASE_SECS), so old
-- /u/<handle> links and @mentions can't be taken over. Keyed by handleKey, like the handles.
CREATE TABLE IF NOT EXISTS handle_history (
  handle_key TEXT PRIMARY KEY,
  handle TEXT NOT NULL,
  wallet TEXT NOT NULL,
  released_at INTEGER NOT NULL
);
