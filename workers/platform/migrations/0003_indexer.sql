-- Indexer read model (workstream: indexer). Rebuildable from chain: see scripts/reindex.mjs.
-- Every row is written with upserts that only touch the columns their source owns, so the
-- same transaction can arrive twice or out of order and the result is the same.
-- u64 amounts fit in INTEGER (i64); Pyth prices are TEXT to keep them exact.

CREATE TABLE IF NOT EXISTS pools (
  address TEXT PRIMARY KEY,
  pool_id INTEGER NOT NULL,
  creator TEXT NOT NULL,
  kind INTEGER NOT NULL,            -- 0 oracle, 1 manual
  mint TEXT NOT NULL,
  vault TEXT NOT NULL,
  stake INTEGER NOT NULL,
  poster_cut_bps INTEGER NOT NULL,
  round_secs INTEGER NOT NULL,
  price_window_secs INTEGER NOT NULL,
  valve_rounds INTEGER NOT NULL,
  n_feeds INTEGER NOT NULL,
  resolver TEXT NOT NULL,
  first_lock_ts INTEGER NOT NULL,
  legs TEXT NOT NULL,               -- JSON [{kind,a,b,bps,label}]
  carry INTEGER NOT NULL DEFAULT 0,
  carry_slot INTEGER NOT NULL DEFAULT 0, -- slot of the settle that set `carry`
  created_sig TEXT NOT NULL,
  created_slot INTEGER NOT NULL,
  created_at INTEGER                -- unix seconds (block time)
);

CREATE TABLE IF NOT EXISTS rounds (
  address TEXT PRIMARY KEY,
  pool TEXT NOT NULL,
  round_id INTEGER,                 -- NULL only until open_round or the account is read (a settle
                                    -- without event logs can arrive first during backfill)
  lock_ts INTEGER,
  end_ts INTEGER,
  state INTEGER NOT NULL DEFAULT 0, -- 0 open, 1 settled, 2 void
  has_result INTEGER NOT NULL DEFAULT 0,
  result_mask INTEGER,
  pot INTEGER,
  paid_score INTEGER,               -- 255 = nobody paid
  winners INTEGER,
  share INTEGER,
  carry_after INTEGER,              -- pool carry right after this round settled
  tickets INTEGER NOT NULL DEFAULT 0,       -- derived from `tickets`
  pick_counts TEXT NOT NULL DEFAULT '[]',   -- derived: JSON array of 32 counts
  opened_sig TEXT,
  opened_slot INTEGER,
  opened_at INTEGER,
  closed_sig TEXT,                  -- settle or void
  closed_slot INTEGER,
  closed_at INTEGER,
  locked_emitted INTEGER NOT NULL DEFAULT 0,
  needs_refresh INTEGER NOT NULL DEFAULT 0, -- 1 when a tx had no event logs; reconcile reads the account
  UNIQUE (pool, round_id)
);
CREATE INDEX IF NOT EXISTS rounds_by_state_lock ON rounds (state, lock_ts DESC, address DESC);
CREATE INDEX IF NOT EXISTS rounds_by_lock ON rounds (lock_ts DESC, address DESC);

CREATE TABLE IF NOT EXISTS tickets (
  address TEXT PRIMARY KEY,         -- Ticket PDA (closed after claim, so history lives here)
  round TEXT NOT NULL,
  pool TEXT NOT NULL,
  -- Entry columns are NULL only while the claim has been seen but the enter hasn't (yet).
  owner TEXT,
  picks INTEGER,                    -- bit i set = yes on leg i
  poster TEXT,                      -- wallet this ticket tails, NULL for an original pick
  payer TEXT,
  entry_sig TEXT,
  entry_slot INTEGER,
  entry_at INTEGER,
  claim_sig TEXT,
  claim_slot INTEGER,
  claimed_at INTEGER,
  payout_owner INTEGER,
  payout_poster INTEGER,
  outcome TEXT                      -- won / lost / refunded; NULL while the round is open
);
CREATE INDEX IF NOT EXISTS tickets_by_owner_time ON tickets (owner, entry_slot DESC, address DESC);
CREATE INDEX IF NOT EXISTS tickets_by_round ON tickets (round);

CREATE TABLE IF NOT EXISTS price_snapshots (
  round TEXT NOT NULL,
  phase INTEGER NOT NULL,           -- 0 start (lock), 1 end
  feed INTEGER NOT NULL,
  price TEXT NOT NULL,
  expo INTEGER NOT NULL,
  publish_ts INTEGER NOT NULL,
  signature TEXT,
  slot INTEGER,
  PRIMARY KEY (round, phase, feed)
);

-- Shared-envelope events (packages/shared/src/events.ts). `id` is deterministic, so
-- INSERT ... ON CONFLICT DO NOTHING is the dedupe step for every consumer downstream.
CREATE TABLE IF NOT EXISTS chain_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  signature TEXT,
  ix_index INTEGER,
  slot INTEGER,
  occurred_at TEXT NOT NULL,
  pool TEXT,
  round TEXT,
  envelope TEXT NOT NULL            -- the full JSON envelope
);
CREATE INDEX IF NOT EXISTS chain_events_by_round ON chain_events (round);
CREATE INDEX IF NOT EXISTS chain_events_by_slot ON chain_events (slot);

-- Every program transaction the indexer has applied (failed ones included, ok = 0).
CREATE TABLE IF NOT EXISTS indexed_txs (
  signature TEXT PRIMARY KEY,
  slot INTEGER NOT NULL,
  block_time INTEGER,
  ok INTEGER NOT NULL,
  source TEXT NOT NULL              -- backfill / poll / webhook
);

-- Signatures getTransaction couldn't return. After a few tries and a few minutes the cron
-- moves past them (skipped = 1) so one bad signature can't block it; reconcile retries them.
CREATE TABLE IF NOT EXISTS indexer_missing (
  signature TEXT PRIMARY KEY,
  slot INTEGER NOT NULL,
  block_time INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS indexer_missing_by_skipped ON indexer_missing (skipped, updated_at);

CREATE TABLE IF NOT EXISTS indexer_cursor (
  name TEXT PRIMARY KEY,
  value TEXT,
  updated_at INTEGER NOT NULL
);
