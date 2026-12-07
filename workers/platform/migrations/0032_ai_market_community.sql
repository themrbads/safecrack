-- AI summaries, trending topics, discussion search and moderation feedback
-- (workstream: ai-market-community, ADR 0026). Everything here is derived data or a cache:
-- market_summaries and the digests can be dropped and regenerated, nothing decides who is paid.
-- Rows are written by cron jobs at most once per round (market) or per day (digest); readers only
-- select them.

-- One row per asset per round. A template row is written first (free); the AI text replaces it
-- (source 'ai') only when the neuron budget allows and the validator accepts the model's numbers.
CREATE TABLE IF NOT EXISTS market_summaries (
  asset TEXT NOT NULL,                 -- SOL | BTC
  round TEXT NOT NULL,                 -- Round address
  round_id INTEGER,
  lock_ts INTEGER NOT NULL,
  source TEXT NOT NULL,                -- template | ai
  tier TEXT NOT NULL,                  -- big | hourly | normal: which rounds may get an AI brief
  facts_json TEXT NOT NULL,            -- the MarketFacts the text was written from
  facts_hash TEXT NOT NULL,
  text_json TEXT NOT NULL,             -- {headline, bullets, volatility, caveat}
  model TEXT,
  neurons INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0, -- failed AI upgrades (stop at 3)
  next_try_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  upgraded_at INTEGER,
  PRIMARY KEY (asset, round)
);
CREATE INDEX IF NOT EXISTS market_summaries_latest ON market_summaries (asset, lock_ts DESC);
-- The job's "which template may become AI" read.
CREATE INDEX IF NOT EXISTS market_summaries_upgrade ON market_summaries (source, tier, lock_ts DESC);

-- Daily closes from CoinGecko (public API, no key needed), one fetch per asset per day.
CREATE TABLE IF NOT EXISTS market_history (
  asset TEXT NOT NULL,
  day TEXT NOT NULL,                   -- UTC YYYY-MM-DD
  close REAL NOT NULL,                 -- USD
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (asset, day)
) WITHOUT ROWID;

-- Small cursors and back-off marks for the two jobs (name -> value).
CREATE TABLE IF NOT EXISTS ai_job_state (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

-- One digest per scope per UTC day (scope: community:<id> | tournament:<id>).
CREATE TABLE IF NOT EXISTS ai_digests (
  scope TEXT NOT NULL,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,                  -- community | tournament
  source TEXT NOT NULL,                -- template | ai
  text_json TEXT NOT NULL,             -- {headline, bullets}
  posts INTEGER NOT NULL,              -- readable public posts used
  new_members INTEGER NOT NULL DEFAULT 0,
  events INTEGER NOT NULL DEFAULT 0,
  announcements INTEGER NOT NULL DEFAULT 0,
  model TEXT,
  neurons INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (scope, day)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS ai_digests_latest ON ai_digests (scope, created_at DESC);

-- Top terms per scope per day (counted in code, no model). label and blurb are filled for the
-- top three when the budget allows.
CREATE TABLE IF NOT EXISTS topic_trends (
  scope TEXT NOT NULL,                 -- public | community:<id>
  day TEXT NOT NULL,
  term TEXT NOT NULL,
  posts INTEGER NOT NULL,
  rank INTEGER NOT NULL,
  label TEXT,
  blurb TEXT,
  PRIMARY KEY (scope, day, term)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS topic_trends_rank ON topic_trends (scope, day, rank);

-- Which public posts are in the Vectorize index (so a delete or hold can remove the vector).
CREATE TABLE IF NOT EXISTS post_vectors (
  post_id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  scope TEXT NOT NULL,
  embedded_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS post_vectors_by_seq ON post_vectors (seq);

-- Moderators marking an AI-influenced hold as right or wrong: the evaluation set for tuning.
-- No post text is stored, only ids, the labels the helper gave and the verdict.
CREATE TABLE IF NOT EXISTS ai_feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_kind TEXT NOT NULL,             -- post | message | ...
  item_id TEXT NOT NULL,
  moderator TEXT NOT NULL,
  labels TEXT NOT NULL DEFAULT '[]',   -- JSON array of AiLabel
  score REAL,
  verdict TEXT NOT NULL,               -- right | wrong
  created_at INTEGER NOT NULL,
  UNIQUE (item_kind, item_id, moderator)
);

-- What the classifier said about a held item, for the moderator's "why held" line.
CREATE TABLE IF NOT EXISTS ai_holds (
  item_kind TEXT NOT NULL,
  item_id TEXT NOT NULL,
  labels TEXT NOT NULL DEFAULT '[]',
  score REAL NOT NULL,
  why TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (item_kind, item_id)
) WITHOUT ROWID;
