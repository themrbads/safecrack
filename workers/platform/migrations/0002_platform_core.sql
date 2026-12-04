-- platform-core: players, wallet sign-in (SIWS) and tester feedback.
-- Conventions (docs/adr/0002-platform-core.md): snake_case, times are unix seconds (INTEGER),
-- wallets are base58 TEXT, booleans are INTEGER 0/1. Mirror: src/lib/db/schema/core.ts.

CREATE TABLE players (
  wallet TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

-- One row per *used* sign-in nonce, written when a signed sign-in succeeds. Nonces themselves are
-- stateless (an HMAC, src/auth/nonce.ts); this row is what makes each one single-use.
CREATE TABLE auth_nonces (
  nonce TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  domain TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_auth_nonces_expires_at ON auth_nonces (expires_at);

-- id is the SHA-256 (hex) of the cookie token, so a leaked table can't be replayed as cookies.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL REFERENCES players (wallet),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE INDEX idx_sessions_wallet ON sessions (wallet);
CREATE INDEX idx_sessions_expires_at ON sessions (expires_at);

CREATE TABLE feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet TEXT NOT NULL,
  rounds INTEGER NOT NULL,
  answer TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_feedback_created_at ON feedback (created_at);
