-- Owned by workstream: solana-extras (migration number claimed with `wt claim d1`).
-- Oracle read side, Token-2022 credential claims and bot chat subscriptions. All of it is a
-- read model or app data: the program owns tickets, money and results.

-- One row per oracle feed (0 = SOL/USD, 1 = BTC/USD), overwritten by the `oracle` cron job
-- about every 5 minutes (about 600 writes a day for the two feeds).
CREATE TABLE IF NOT EXISTS oracle_health (
  feed INTEGER PRIMARY KEY,
  symbol TEXT NOT NULL,
  price TEXT,                       -- decimal integer string, scaled by 10^expo (like the program)
  conf TEXT,                        -- same scale
  expo INTEGER,
  publish_ts INTEGER,               -- the oracle's own publish time (unix seconds)
  slot INTEGER,                     -- slot the account was read at
  read_state TEXT NOT NULL,         -- 'ok' | 'missing' (no usable account) | 'error' (RPC failed)
  checked_at INTEGER NOT NULL,      -- unix seconds of the last attempt
  last_ok_at INTEGER,               -- last attempt that read a usable price
  gap_since INTEGER                 -- first failed attempt since last_ok_at (NULL while healthy)
);

-- The price window reads can ask for a feed's history by time without scanning the table.
CREATE INDEX IF NOT EXISTS price_snapshots_by_feed_ts ON price_snapshots (feed, publish_ts);

-- One credential per achievement and wallet. The row is written before anything touches the
-- chain, so a retry finds it and never mints a second time.
CREATE TABLE IF NOT EXISTS credential_claims (
  achievement TEXT NOT NULL,
  wallet TEXT NOT NULL,
  mint TEXT NOT NULL,               -- address of the mint (a fresh keypair per claim)
  state TEXT NOT NULL,              -- 'pending' | 'minted' | 'failed'
  signature TEXT,                   -- the mint transaction
  reveal_ack INTEGER NOT NULL DEFAULT 0,  -- 1: player confirmed the wallet link is public
  created_at INTEGER NOT NULL,
  minted_at INTEGER,
  PRIMARY KEY (achievement, wallet)
);
CREATE INDEX IF NOT EXISTS credential_claims_by_wallet ON credential_claims (wallet, created_at DESC);
CREATE INDEX IF NOT EXISTS credential_claims_by_mint ON credential_claims (mint);

-- Telegram chats and Discord guilds that talked to the bots. `subscribed` chats get result posts.
CREATE TABLE IF NOT EXISTS bot_chats (
  platform TEXT NOT NULL,           -- 'telegram' | 'discord'
  chat_id TEXT NOT NULL,
  subscribed INTEGER NOT NULL DEFAULT 0,
  last_round TEXT,                  -- last round posted (at most 1 post per round)
  last_post_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (platform, chat_id)
);
CREATE INDEX IF NOT EXISTS bot_chats_subscribed ON bot_chats (platform, subscribed);
