-- progression: XP, levels, achievements, streaks and quests (workstream: progression).
-- Everything here except quest claims is derived from the indexer's read model (tickets in
-- settled rounds) and can be rebuilt from it. Rules: packages/shared/src/progression.ts,
-- decisions: docs/adr/0009-streaks-and-xp-rules.md. Times are unix seconds (UTC).

-- One row per XP grant. id = `wallet:source:sourceId`, so granting the same thing twice is a
-- no-op. Derived sources (ticket, win-streak, day-streak, achievement) use the round's time as
-- created_at so a rebuild writes identical rows; quest claims use the claim time.
CREATE TABLE xp_ledger (
  id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  source TEXT NOT NULL,             -- ticket / win-streak / day-streak / achievement / quest
  source_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  reason TEXT NOT NULL,
  signature TEXT,                   -- evidence: the ticket entry or settle signature
  rules_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX xp_ledger_by_wallet ON xp_ledger (wallet, source, created_at);

-- Cached totals and the evaluator's fold state (watermark = last folded round).
CREATE TABLE player_progress (
  wallet TEXT PRIMARY KEY,
  xp_total INTEGER NOT NULL DEFAULT 0,
  xp_derived INTEGER NOT NULL DEFAULT 0,
  xp_quests INTEGER NOT NULL DEFAULT 0,
  level INTEGER NOT NULL DEFAULT 1,
  rules_version INTEGER NOT NULL,
  last_time INTEGER,                -- watermark: (round time, round address)
  last_round TEXT,
  rounds INTEGER NOT NULL DEFAULT 0,
  calls INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  win_streak INTEGER NOT NULL DEFAULT 0,
  best_win_streak INTEGER NOT NULL DEFAULT 0,
  day_streak INTEGER NOT NULL DEFAULT 0,
  best_day_streak INTEGER NOT NULL DEFAULT 0,
  last_day TEXT,                    -- YYYY-MM-DD of the last played day
  freezes INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL,              -- JSON fold state (FoldState in src/progression/fold.ts)
  credential_ref TEXT,              -- soulbound credential, filled by solana-extras later
  updated_at INTEGER NOT NULL
);
CREATE TABLE achievements_earned (
  wallet TEXT NOT NULL,
  achievement_id TEXT NOT NULL,     -- `id` or `id@season` for seasonal ones
  tier TEXT NOT NULL,
  earned_at INTEGER NOT NULL,       -- the round's time
  round TEXT,
  evidence TEXT NOT NULL,           -- JSON array of signatures (ticket entries, settle)
  credential_ref TEXT,
  PRIMARY KEY (wallet, achievement_id)
);

-- Per wallet per period: `d-YYYY-MM-DD`, `w-YYYY-MM-DD` (Monday) and `s-<season>`.
-- data: JSON (maxRun, run, days, ref, special, done) used for quest progress.
CREATE TABLE progression_periods (
  wallet TEXT NOT NULL,
  period_key TEXT NOT NULL,
  rounds INTEGER NOT NULL,
  tickets INTEGER NOT NULL,
  calls INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (wallet, period_key)
);

CREATE TABLE seasons (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL          -- exclusive
);
-- The first season. Later seasons are rows added by a migration (or an admin tool later).
INSERT INTO seasons (id, name, starts_at, ends_at)
VALUES ('winter-2026', 'Winter 2026', 1796083200, 1803859200); -- 2026-12-01 .. 2027-03-01 UTC

-- Rounds the evaluator has folded in, and what it saw, so a round that gains tickets later
-- (backfill order) or was folded under older rules gets evaluated again.
CREATE TABLE progression_rounds (
  round TEXT PRIMARY KEY,
  tickets_seen INTEGER NOT NULL,
  pending INTEGER NOT NULL,         -- tickets whose entry isn't indexed yet
  rules_version INTEGER NOT NULL,
  fingerprint TEXT,                 -- state:result_mask:closed_at:tickets when folded; NULL while part done
  wip TEXT,                         -- JSON {fp, after}: a round split over ticks, wallets <= after are done
  evaluated_at INTEGER NOT NULL
);

CREATE TABLE progression_cursor (
  name TEXT PRIMARY KEY,
  value TEXT,
  updated_at INTEGER NOT NULL
);

-- Events from later waves (communities, tournaments, social graph, notifications) that
-- progression shows in the feed and uses for event-driven quests. id is the sender's event id.
CREATE TABLE progression_events (
  id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  type TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX progression_events_by_wallet ON progression_events (wallet, occurred_at DESC);
