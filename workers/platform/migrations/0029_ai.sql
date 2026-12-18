-- Shared AI gateway (workstream: ai-assistant, ADR 0023). Nothing here is money or history.
-- Everything can be dropped at any time; the assistant just starts a fresh day.

-- Neurons spent per UTC day and bucket (chat, market, community, moderation, embed). One row per
-- bucket per day, so a reservation is one conditional UPDATE and its `changes` says if it fit.
CREATE TABLE IF NOT EXISTS ai_budget (
  day TEXT NOT NULL,                 -- UTC YYYY-MM-DD
  bucket TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,   -- neurons reserved or spent
  calls INTEGER NOT NULL DEFAULT 0,  -- model calls (for the measured cost per question)
  PRIMARY KEY (day, bucket)
);

-- Questions a wallet asked today. Counts only: the question and the answer are never stored.
CREATE TABLE IF NOT EXISTS ai_usage_user (
  wallet TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (wallet, day)
);

-- Cached AI summaries (market briefs, discussion digests). Rows expire; stale rows may be served
-- when the budget is empty. `value` is JSON, capped by cachedSummary.
CREATE TABLE IF NOT EXISTS ai_cache (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_cache_by_expiry ON ai_cache (expires_at);
