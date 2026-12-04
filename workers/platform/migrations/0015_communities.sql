-- communities: community rows and memberships (Wave 3 contract 5, docs/roadmap/briefs/communities.md).
-- Conventions (docs/adr/0002-platform-core.md): snake_case, unix seconds, base58 wallets,
-- booleans INTEGER 0/1, JSON arrays as TEXT. Mirror: src/lib/db/schema/communities.ts.

CREATE TABLE communities (
  id TEXT PRIMARY KEY,                         -- short stable id, used in scopes ("community:<id>")
  slug TEXT NOT NULL UNIQUE,                   -- lowercase, 3 to 30, /c/<slug>
  name TEXT NOT NULL,                          -- up to 40
  description TEXT NOT NULL DEFAULT '',        -- up to 280
  image TEXT,                                  -- preset id ("crest-3") or a media id later
  visibility TEXT NOT NULL DEFAULT 'public',   -- public | private
  join_mode TEXT NOT NULL DEFAULT 'open',      -- open | request | invite
  tags TEXT NOT NULL DEFAULT '[]',             -- JSON array, up to 5 from COMMUNITY_TAGS
  kind TEXT NOT NULL DEFAULT 'player',         -- starter | player | creator
  verified_creator INTEGER NOT NULL DEFAULT 0, -- set by an admin script only
  owner TEXT NOT NULL,                         -- wallet; also a community_members row with role owner
  rules TEXT NOT NULL DEFAULT '[]',            -- JSON array of up to 10 short strings
  rules_version INTEGER NOT NULL DEFAULT 1,    -- bumped on every rules edit; members re-accept
  member_count INTEGER NOT NULL DEFAULT 0,     -- active members, updated in the same batch as joins
  pending_count INTEGER NOT NULL DEFAULT 0,    -- open join requests (capped)
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL,             -- joins, posts, events: the stats job reads by this
  archived_at INTEGER                          -- set by moderation (adapter remove) or the owner
);
CREATE INDEX idx_communities_owner ON communities (owner);
CREATE INDEX idx_communities_last_active ON communities (last_active_at);
CREATE INDEX idx_communities_members ON communities (visibility, archived_at, member_count DESC);

CREATE TABLE community_members (
  community_id TEXT NOT NULL REFERENCES communities (id),
  wallet TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',         -- owner | admin | mod | member
  status TEXT NOT NULL,                        -- active | pending | invited | banned | left
  joined_at INTEGER,                           -- first time status became active
  updated_at INTEGER NOT NULL,
  notify_pref TEXT NOT NULL DEFAULT 'announcements', -- all | announcements | none
  rules_accepted INTEGER NOT NULL DEFAULT 0,   -- rules_version the member accepted
  invited_by TEXT,
  PRIMARY KEY (community_id, wallet)
);
CREATE INDEX idx_community_members_wallet ON community_members (wallet, status);
CREATE INDEX idx_community_members_list ON community_members (community_id, status, joined_at);
