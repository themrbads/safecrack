-- Security and compliance (workstream: security-compliance). Every table here is only written
-- when its Worker flag is "on" (FEATURE_ABUSE_RULES, FEATURE_PLAY_LIMITS, FEATURE_AGE_GATE,
-- FEATURE_ADMIN_FRESH_SIGNIN), so applying this migration changes nothing for players.

-- Abuse signals: one row per fact (a faucet claim from a network, a farming pattern). `ip_hash` is
-- HMAC(secret, day + ip), a different value every UTC day, so it can count a network inside one
-- day and can't follow anyone across days. Used to HOLD rewards, never to ban silently.
CREATE TABLE IF NOT EXISTS abuse_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet TEXT NOT NULL,
  signal TEXT NOT NULL,             -- faucet_claim | faucet_many_wallets | referral_ring | ...
  weight INTEGER NOT NULL,          -- adds to riskOf(wallet)
  day TEXT NOT NULL,                -- YYYY-MM-DD (UTC)
  ip_hash TEXT,
  ref TEXT NOT NULL DEFAULT '',     -- dedupe key part (e.g. a signature or the other wallet)
  created_at INTEGER NOT NULL,
  UNIQUE (wallet, signal, day, ref)
);
CREATE INDEX IF NOT EXISTS idx_abuse_signals_wallet ON abuse_signals (wallet, day);
CREATE INDEX IF NOT EXISTS idx_abuse_signals_hash ON abuse_signals (ip_hash, day, signal);

-- A reward or faucet payout that is waiting for a person or a timer. `status` moves held ->
-- released (the reward counts) or held -> clawback (it does not). Nothing here bans a wallet.
CREATE TABLE IF NOT EXISTS abuse_holds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet TEXT NOT NULL,
  kind TEXT NOT NULL,               -- referral | faucet | xp | ...
  ref TEXT NOT NULL,                -- what is held (a referral id, a signature)
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'held',   -- held | released | clawback
  created_at INTEGER NOT NULL,
  release_at INTEGER,               -- a timer hold can release itself after this unix second
  reviewed_by TEXT,
  reviewed_at INTEGER,
  UNIQUE (wallet, kind, ref)
);
CREATE INDEX IF NOT EXISTS idx_abuse_holds_status ON abuse_holds (status, created_at);

-- Play limits and cool-off, chosen by the player (ADR 0036 B). Raising or removing a limit waits
-- 24 h in `pending_*`; lowering applies at once. `cool_off_until` only ever moves later.
CREATE TABLE IF NOT EXISTS play_limits (
  wallet TEXT PRIMARY KEY,
  daily_tickets INTEGER,            -- null = no limit
  reminder_minutes INTEGER,         -- null = no reminder
  pending TEXT,                     -- JSON {dailyTickets?, reminderMinutes?} waiting for effective_at
  pending_at INTEGER,               -- unix second the pending change applies
  cool_off_until INTEGER,           -- unix second, null = not cooling off
  updated_at INTEGER NOT NULL
);

-- Tickets relayed per wallet per UTC day. Only wallets with a daily limit get a row.
CREATE TABLE IF NOT EXISTS play_counters (
  wallet TEXT NOT NULL,
  day TEXT NOT NULL,                -- YYYY-MM-DD (UTC)
  tickets INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (wallet, day)
);

-- Which version of the Terms, Privacy Policy, Cookie note and Responsible Play page a wallet
-- accepted, with the 18+ self-declaration. No age, no ID, no KYC (ADR 0036 C).
CREATE TABLE IF NOT EXISTS legal_acceptances (
  wallet TEXT NOT NULL,
  version TEXT NOT NULL,
  accepted_at INTEGER NOT NULL,
  PRIMARY KEY (wallet, version)
);

-- Admin writes: who, which route, the answer. No request bodies (they can hold private text).
CREATE TABLE IF NOT EXISTS admin_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_at ON admin_audit (at);

-- Content-Security-Policy violation counts per day and directive. The report endpoint only
-- counts; it never stores URLs, so a report can't carry anything private into D1.
CREATE TABLE IF NOT EXISTS csp_counts (
  day TEXT NOT NULL,
  directive TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, directive)
);
