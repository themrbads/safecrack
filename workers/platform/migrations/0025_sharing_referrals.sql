-- sharing-growth: stored share cards and referrals (docs/adr/0007-sharing-and-referrals.md).
-- Conventions (docs/adr/0002-platform-core.md): snake_case, unix seconds, base58 TEXT wallets.
-- Mirror: src/lib/db/schema/share.ts.

-- Rendered card PNGs. id = "<card id>:<content hash>", so new content gets a new row and old
-- rows are just never asked for again; the oldest are deleted beyond the cap in the ADR.
CREATE TABLE share_cards (
  id TEXT PRIMARY KEY,
  png BLOB NOT NULL,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_share_cards_created_at ON share_cards (created_at);

-- Created by an admin script (scripts/referral-campaign.mjs). Caps are per referrer.
CREATE TABLE referral_campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER,
  daily_cap INTEGER,                -- qualified-or-pending invites per referrer per day
  total_cap INTEGER,                -- per referrer for the whole campaign
  created_at INTEGER NOT NULL
);

CREATE TABLE referral_codes (
  code TEXT PRIMARY KEY,            -- 8 chars, REFERRAL_ALPHABET (packages/shared/src/share.ts)
  wallet TEXT NOT NULL,
  campaign TEXT REFERENCES referral_campaigns (id),
  created_at INTEGER NOT NULL
);
-- One code per wallet per campaign (NULL campaign = the player's everyday code).
CREATE UNIQUE INDEX idx_referral_codes_wallet_campaign ON referral_codes (wallet, IFNULL(campaign, ''));

-- One row per referred wallet: the first attribution wins and is never overwritten.
CREATE TABLE referrals (
  referred TEXT PRIMARY KEY,
  referrer TEXT NOT NULL,
  code TEXT NOT NULL,
  campaign TEXT,
  ip_bucket TEXT,                   -- keyed hash of the sign-in IP's /24 (v4) or /48 (v6), never the IP
  status TEXT NOT NULL,             -- pending / qualified / rejected
  reason TEXT,                      -- why rejected (self_referral, linked_wallet, same_ip_bucket, ...)
  first_seen INTEGER NOT NULL,
  qualified_at INTEGER,
  qualifying_ticket TEXT,           -- the indexed ticket that qualified it
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_referrals_referrer_status ON referrals (referrer, status);
CREATE INDEX idx_referrals_status_first_seen ON referrals (status, first_seen);
CREATE INDEX idx_referrals_campaign_status ON referrals (campaign, status);

-- IP buckets a signed-in wallet used on referral screens, to spot a referrer inviting themselves.
CREATE TABLE referral_ip_buckets (
  wallet TEXT NOT NULL,
  bucket TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (wallet, bucket)
);
CREATE INDEX idx_referral_ip_buckets_bucket ON referral_ip_buckets (bucket);

-- The reward ledger: id = "referral:<referred wallet>", so a reward can't be granted twice.
-- XP and badges themselves are progression's; this row only records that we sent the event.
CREATE TABLE referral_rewards (
  id TEXT PRIMARY KEY,
  referrer TEXT NOT NULL,
  referred TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  sent_at INTEGER                   -- when ReferralQualified went to the queue; NULL = retry
);
CREATE INDEX idx_referral_rewards_unsent ON referral_rewards (sent_at);

-- Referrers whose qualified players look like one person. Reviewed by an admin; no auto-ban.
CREATE TABLE referral_flags (
  referrer TEXT PRIMARY KEY,
  reason TEXT NOT NULL,             -- one_ip_bucket / one_funding_wallet
  details TEXT,                     -- JSON
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reviewed_by TEXT,
  verdict TEXT                      -- ok / abuse, set by the reviewer
);

-- Blink buys: the daily budget is charged when a ticket is built and given back by a sweep if no
-- ticket landed (nothing tells us whether a wallet signed). One row per account per vault.
CREATE TABLE blink_reservations (
  round TEXT NOT NULL,              -- rounds.address
  account TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (round, account)
);
CREATE INDEX idx_blink_reservations_created_at ON blink_reservations (created_at);
