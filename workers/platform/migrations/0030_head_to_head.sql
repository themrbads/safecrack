-- head-to-head (workstream: head-to-head, ADR 0024). `duels`, `duel_links` and `duel_pairs` are a
-- read model of the on-chain Duel escrow: the indexer handlers write them, every statement is an
-- upsert that owns its own columns (order-free, safe to replay), and a force reindex rebuilds them.
-- `challenges` and `challenge_board` are app data: invitations, messages, share links, rematch
-- parents and the daily leaderboard. Money is decided on chain, never by these rows.
CREATE TABLE duels (
  address TEXT PRIMARY KEY,         -- Duel PDA
  -- create_duel columns. NULL only until the create is seen (a later instruction can arrive first
  -- during a backfill, which walks backwards).
  pool TEXT,
  round TEXT,
  round_id INTEGER,
  duel_id TEXT,                     -- u64 as text
  challenger TEXT,
  invited TEXT,                     -- named opponent, NULL for an open duel
  stake INTEGER,                    -- base units (6 decimals)
  rent_payer TEXT,                  -- who paid the Duel and escrow rent (the relayer); refunded here on close
  created_sig TEXT,
  created_slot INTEGER,
  created_at INTEGER,
  -- accept_duel columns
  accepted_by TEXT,
  accepted_sig TEXT,
  accepted_at INTEGER,
  -- settle_duel columns. Scores: -1 for an unlinked side; winner NULL on any refund.
  settled_sig TEXT,
  settled_at INTEGER,
  voided INTEGER NOT NULL DEFAULT 0,
  challenger_score INTEGER,
  opponent_score INTEGER,
  winner TEXT,
  to_challenger INTEGER,
  to_opponent INTEGER,
  -- cancel_duel columns
  cancelled_sig TEXT,
  cancelled_at INTEGER
);
CREATE INDEX duels_by_challenger ON duels (challenger, created_at DESC);
CREATE INDEX duels_by_accepted ON duels (accepted_by, created_at DESC);
CREATE INDEX duels_by_invited ON duels (invited) WHERE invited IS NOT NULL;
CREATE INDEX duels_by_settled ON duels (settled_at) WHERE settled_at IS NOT NULL;
CREATE INDEX duels_by_round ON duels (round);

-- One row per side that linked a ticket. Picks are NULL only when the event was missing.
CREATE TABLE duel_links (
  duel TEXT NOT NULL,
  player TEXT NOT NULL,
  ticket TEXT,
  picks INTEGER,
  sig TEXT,
  linked_at INTEGER,
  PRIMARY KEY (duel, player)
);

-- a < b (sorted), so both sides find the same row. Recomputed from `duels` on every settle, never
-- incremented; counts only duels where both sides linked and the round was not voided.
CREATE TABLE duel_pairs (
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  wins_a INTEGER NOT NULL,
  wins_b INTEGER NOT NULL,
  ties INTEGER NOT NULL,
  settled INTEGER NOT NULL,
  last_at INTEGER,
  PRIMARY KEY (a, b)
);

CREATE TABLE challenges (
  id TEXT PRIMARY KEY,              -- random share token, no wallet in it
  duel TEXT NOT NULL UNIQUE,        -- Duel PDA; a double submit finds the same row
  challenger TEXT NOT NULL,
  opponent TEXT,                    -- named opponent wallet, NULL for an open challenge
  pool TEXT NOT NULL,
  round TEXT NOT NULL,
  round_id INTEGER,
  stake INTEGER NOT NULL,           -- base units, as read from the Duel account at create
  message TEXT,
  -- Only what the chain doesn't say: invited, declined, expired, blocked. accepted, linked,
  -- settled and cancelled come from `duels` (see challenges/status.ts).
  status TEXT NOT NULL DEFAULT 'invited',
  parent_id TEXT,
  created_at INTEGER NOT NULL,
  declined_at INTEGER,
  lock_ts INTEGER,                  -- copied from the Duel account at create (the expiry job reads it)
  accept_notified INTEGER NOT NULL DEFAULT 0,
  result_notified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX challenges_by_challenger ON challenges (challenger, created_at DESC);
CREATE INDEX challenges_by_opponent ON challenges (opponent, created_at DESC) WHERE opponent IS NOT NULL;
CREATE INDEX challenges_by_open_lock ON challenges (lock_ts) WHERE status = 'invited';
CREATE INDEX challenges_by_parent ON challenges (parent_id) WHERE parent_id IS NOT NULL;

-- Challenge leaderboard rows (hourly rollup, top 200 kept, 50 shown). A rank needs 5 settled duels.
CREATE TABLE challenge_board (
  wallet TEXT PRIMARY KEY,
  wins INTEGER NOT NULL,
  losses INTEGER NOT NULL,
  ties INTEGER NOT NULL,
  settled INTEGER NOT NULL,
  won INTEGER NOT NULL,             -- play-USDC base units won, net of the stake
  computed_at INTEGER NOT NULL
);
CREATE INDEX challenge_board_by_wins ON challenge_board (wins DESC, settled ASC);

-- Small key/value for the job (last rollup hour, so it runs once an hour).
CREATE TABLE challenge_state (
  k TEXT PRIMARY KEY,
  v INTEGER NOT NULL
);
