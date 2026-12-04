-- Social graph (workstream: social-graph). ADR 0017, research notes
-- docs/research/social-graph-architecture.md and feed-ranking-and-discovery.md.
-- Off-chain app data: follows, privacy, mutes and the feed's activity rows. Nothing here decides
-- who is paid.

-- One row per follow edge. status: active | pending (a private account hasn't accepted yet).
-- UNIQUE (follower, followee) makes following twice a no-op and answers isFollowing.
CREATE TABLE IF NOT EXISTS follows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  follower TEXT NOT NULL,
  followee TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  notify_bell INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (follower, followee)
);
-- Lists both ways, newest first (cursor: created_at desc, id desc).
CREATE INDEX IF NOT EXISTS idx_follows_followee ON follows (followee, status, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_follows_follower ON follows (follower, status, created_at DESC, id DESC);

-- Denormalised counts of active follows, updated in the same batch as the follow row, so no
-- request ever runs COUNT(*). The nightly job recounts and fixes any drift.
CREATE TABLE IF NOT EXISTS follow_counts (
  wallet TEXT PRIMARY KEY,
  followers INTEGER NOT NULL DEFAULT 0,
  following INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0       -- pending follows waiting on this wallet
);

-- Pairs that have ever followed: "new follower" notifies once per pair, ever, so unfollow and
-- refollow can't be used to ping someone again.
CREATE TABLE IF NOT EXISTS follow_seen (
  follower TEXT NOT NULL,
  followee TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (follower, followee)
) WITHOUT ROWID;

-- No row = DEFAULT_PRIVACY (packages/shared/src/social.ts).
CREATE TABLE IF NOT EXISTS privacy_settings (
  wallet TEXT PRIMARY KEY,
  approve_followers INTEGER NOT NULL DEFAULT 0,
  show_followers INTEGER NOT NULL DEFAULT 1,
  show_following INTEGER NOT NULL DEFAULT 1,
  show_activity INTEGER NOT NULL DEFAULT 1,
  dm TEXT NOT NULL DEFAULT 'requests',       -- everyone | requests | followers | nobody
  appear_in_suggestions INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

-- Mutes are silent: the muted wallet is never told. scope: feed (feed only) | all (feed,
-- replies and notifications).
CREATE TABLE IF NOT EXISTS mutes (
  muter TEXT NOT NULL,
  muted TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'all',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (muter, muted)
) WITHOUT ROWID;

-- Feed-worthy things people did, pull-on-read (ADR 0017: no fan-out on write).
-- created_at is when the row was written, so it rises with id and windows the feed by id;
-- occurred_at is when it happened (shown in the app).
CREATE TABLE IF NOT EXISTS activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref_type TEXT,
  ref_id TEXT,
  payload TEXT NOT NULL DEFAULT '{}',        -- JSON, at most 400 bytes
  occurred_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_activities_actor ON activities (actor, id DESC);
CREATE INDEX IF NOT EXISTS idx_activities_created ON activities (created_at);

-- Popular players, rebuilt by the nightly `social-nightly` job and read by one query.
CREATE TABLE IF NOT EXISTS player_discovery (
  rank INTEGER PRIMARY KEY,
  wallet TEXT NOT NULL,
  followers INTEGER NOT NULL,
  gained_7d INTEGER NOT NULL,
  calls INTEGER NOT NULL,
  accuracy REAL,                             -- 0..1, NULL when not known
  built_at INTEGER NOT NULL
);

-- Small key/value state for the social jobs (last nightly run).
CREATE TABLE IF NOT EXISTS social_state (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
