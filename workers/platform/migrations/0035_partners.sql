-- Partners (workstream: partners; ADRs 0030 to 0032). Ecosystem projects that apply, get approved,
-- sponsor a vault with their own wallet and see counts. None of this is money: the program owns
-- money, and sponsor funding is proved by the indexer's PotFunded rows in chain_events.
-- Conventions (ADR 0002): snake_case, unix seconds, base58 TEXT.

CREATE TABLE IF NOT EXISTS partners (
  id TEXT PRIMARY KEY,                    -- "pt_" + 16 hex
  slug TEXT NOT NULL UNIQUE,
  slug_key TEXT NOT NULL UNIQUE,          -- look-alike skeleton of the slug (jup1ter = jupiter)
  name TEXT NOT NULL,
  kind TEXT NOT NULL,                     -- packages/shared/src/partners.ts PARTNER_KINDS
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'suspended')),
  owner TEXT NOT NULL,                    -- wallet that applied; never shown publicly
  tagline TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  accent TEXT,                            -- #rrggbb or NULL; the page checks contrast before use
  links TEXT NOT NULL DEFAULT '[]',       -- JSON array of https URLs
  logo BLOB,                              -- PNG or WebP, at most 32 KB (magic bytes checked)
  logo_type TEXT,
  logo_at INTEGER,                        -- last upload, for the one-an-hour limit
  note TEXT NOT NULL DEFAULT '',          -- why they applied; admin only
  follower_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT
);
CREATE INDEX IF NOT EXISTS partners_by_status ON partners (status, created_at);
CREATE INDEX IF NOT EXISTS partners_by_owner ON partners (owner);

CREATE TABLE IF NOT EXISTS partner_members (
  partner_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor')),
  added_at INTEGER NOT NULL,
  PRIMARY KEY (partner_id, wallet)
);
CREATE INDEX IF NOT EXISTS partner_members_by_wallet ON partner_members (wallet);

-- Every admin decision and brand change that matters, kept forever.
CREATE TABLE IF NOT EXISTS partner_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  partner_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,                   -- apply, approve, reject, suspend, reinstate, logo, key_grant, ...
  note TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS partner_audit_by_partner ON partner_audit (partner_id, id);
CREATE INDEX IF NOT EXISTS partner_audit_by_day ON partner_audit (action, at);

CREATE TABLE IF NOT EXISTS partner_follows (
  partner_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (partner_id, wallet)
);
CREATE INDEX IF NOT EXISTS partner_follows_by_wallet ON partner_follows (wallet);

CREATE TABLE IF NOT EXISTS partner_campaigns (
  id TEXT PRIMARY KEY,                    -- "pc_" + 16 hex
  partner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  theme TEXT NOT NULL,                    -- a vault-modes theme id the admin builds from
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  funding_plan TEXT NOT NULL DEFAULT '',
  pool TEXT,                              -- set by the admin when the vault exists
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'active', 'ended', 'rejected', 'cancelled')),
  rewards TEXT NOT NULL DEFAULT '{}',     -- JSON RewardConfig (xp and badge for played and won)
  admin_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  decided_by TEXT
);
CREATE INDEX IF NOT EXISTS partner_campaigns_by_partner ON partner_campaigns (partner_id, status);
CREATE INDEX IF NOT EXISTS partner_campaigns_by_status ON partner_campaigns (status, starts_at);
CREATE UNIQUE INDEX IF NOT EXISTS partner_campaigns_by_pool ON partner_campaigns (pool) WHERE pool IS NOT NULL;

-- Counts per campaign per UTC day. campaign_id '' = the partner page itself (no campaign yet).
-- Raw numbers live here; the API applies the "fewer than 5 players" rule (ADR 0032).
CREATE TABLE IF NOT EXISTS partner_campaign_daily (
  partner_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  day TEXT NOT NULL,                      -- YYYY-MM-DD, UTC
  views INTEGER NOT NULL DEFAULT 0,
  embed_views INTEGER NOT NULL DEFAULT 0,
  link_clicks INTEGER NOT NULL DEFAULT 0,
  signups INTEGER NOT NULL DEFAULT 0,
  tickets INTEGER NOT NULL DEFAULT 0,
  players INTEGER NOT NULL DEFAULT 0,
  pot_added INTEGER NOT NULL DEFAULT 0,   -- play-USDC base units from partner wallets' PotFunded
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (partner_id, campaign_id, day)
);

CREATE TABLE IF NOT EXISTS partner_announcements (
  id TEXT PRIMARY KEY,                    -- "pa_" + 16 hex
  partner_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  author TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  admin_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT,
  -- Delivery to followers, in pages: last follower wallet notified and when it finished.
  sent_cursor TEXT NOT NULL DEFAULT '',
  sent_failures INTEGER NOT NULL DEFAULT 0,   -- in a row for the wallet after the cursor
  sent_done_at INTEGER
);
CREATE INDEX IF NOT EXISTS partner_announcements_by_partner ON partner_announcements (partner_id, created_at);
CREATE INDEX IF NOT EXISTS partner_announcements_by_status ON partner_announcements (status, created_at);

-- Admin grants of public-api key scopes and the `partner` tier. public-api's middleware reads
-- this table; a suspended partner's grants are ignored (ADR 0030).
CREATE TABLE IF NOT EXISTS partner_key_grants (
  key_id TEXT PRIMARY KEY,                -- public-api api_keys.id
  partner_id TEXT NOT NULL,
  scopes TEXT NOT NULL DEFAULT '[]',      -- JSON array of PARTNER_SCOPES
  granted_by TEXT NOT NULL,
  granted_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS partner_key_grants_by_partner ON partner_key_grants (partner_id);

-- Reward events already sent, so the job never repeats work: (campaign, wallet, kind).
CREATE TABLE IF NOT EXISTS partner_rewards_sent (
  campaign_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('played', 'won')),
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (campaign_id, wallet, kind)
);

-- The rollup and the reward pass read tickets of one pool by time. (indexer's table; additive index)
CREATE INDEX IF NOT EXISTS tickets_by_pool_time ON tickets (pool, entry_at);
