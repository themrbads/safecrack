-- moderation: blocks, sanctions, reports, mod log, appeals, guideline acceptances.
-- Conventions (docs/adr/0002-platform-core.md): snake_case, unix seconds, base58 wallets.
-- Scopes are scopeKey() strings from packages/shared/src/safety.ts ("public", "community:<id>")
-- plus "global" for site-wide sanctions. Mirror: src/lib/db/schema/safety.ts.
-- Model and retention: docs/adr/0013-safety-model.md.

-- One row per (blocker, blocked). blockedSet() reads both directions in one query.
CREATE TABLE blocks (
  blocker TEXT NOT NULL,
  blocked TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker, blocked)
) WITHOUT ROWID;
CREATE INDEX idx_blocks_blocked ON blocks (blocked, blocker);

-- Global moderators besides ADMIN_WALLETS (scripts/moderators.mjs edits it). role: admin | mod.
CREATE TABLE moderators (
  wallet TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  added_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- A moderator who removed too much too fast is paused until `until` (any scope).
CREATE TABLE mod_pauses (
  wallet TEXT PRIMARY KEY,
  until INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Every moderation action against a person or their content. kind: remove | warn | mute | ban.
-- remove: target_kind/target_id name the content and `snapshot` keeps its text for appeals
-- (nulled by the retention job 30 days after the removal). mute and ban: expires_at NULL = no
-- expiry (bans only). lifted_at: undone, reversed on appeal, or restored.
CREATE TABLE sanctions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet TEXT NOT NULL,
  scope TEXT NOT NULL,
  kind TEXT NOT NULL,
  reason TEXT NOT NULL,
  note TEXT,
  target_kind TEXT,
  target_id TEXT,
  snapshot TEXT,
  issued_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  lifted_at INTEGER,
  lifted_by TEXT
);
CREATE INDEX idx_sanctions_wallet ON sanctions (wallet, lifted_at, expires_at);
CREATE INDEX idx_sanctions_scope_time ON sanctions (scope, created_at);
CREATE INDEX idx_sanctions_target ON sanctions (target_kind, target_id);

-- One row per report. reporter is a wallet, or "system" for content checkContent held.
-- snapshot: JSON {text, author, createdAt, context?} taken at report time, so an edit or delete
-- by the author can't erase the evidence.
CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  reason TEXT NOT NULL,
  note TEXT,
  snapshot TEXT,
  weight REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  handled_by TEXT,
  handled_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_reports_reporter_target ON reports (reporter, target_kind, target_id);
CREATE INDEX idx_reports_target_time ON reports (target_kind, target_id, created_at);
CREATE INDEX idx_reports_reporter_time ON reports (reporter, created_at);
CREATE INDEX idx_reports_handled ON reports (status, handled_at);

-- The moderator queue: one row per reported target, so a page is one indexed read.
CREATE TABLE report_targets (
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  author TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  open_reports INTEGER NOT NULL DEFAULT 0,
  weight REAL NOT NULL DEFAULT 0,
  held INTEGER NOT NULL DEFAULT 0,
  labels TEXT,
  snapshot TEXT,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  handled_by TEXT,
  handled_at INTEGER,
  PRIMARY KEY (target_kind, target_id)
) WITHOUT ROWID;
CREATE INDEX idx_report_targets_queue ON report_targets (status, scope, weight DESC, first_at);

-- Reporter weight: dismissed reports lower it, actioned ones raise it (docs/adr/0013).
CREATE TABLE reporter_stats (
  wallet TEXT PRIMARY KEY,
  actioned INTEGER NOT NULL DEFAULT 0,
  dismissed INTEGER NOT NULL DEFAULT 0,
  flagged INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- Append only. action: remove | restore | warn | mute | ban | lift | dismiss | hold | undo |
-- appeal_upheld | appeal_reversed | pause. target_kind: a content kind, "user", "report", "appeal".
CREATE TABLE mod_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_wallet TEXT,
  scope TEXT NOT NULL,
  reason TEXT NOT NULL,
  note TEXT,
  sanction_id INTEGER,
  undo_of INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_mod_log_scope ON mod_log (scope, id);
CREATE INDEX idx_mod_log_actor_time ON mod_log (actor, created_at);
CREATE INDEX idx_mod_log_time ON mod_log (created_at);

-- One appeal per sanction, reviewed by a moderator other than the one who issued it.
CREATE TABLE appeals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sanction_id INTEGER NOT NULL UNIQUE,
  wallet TEXT NOT NULL,
  scope TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  reviewed_by TEXT,
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_appeals_queue ON appeals (status, scope, id);
CREATE INDEX idx_appeals_wallet ON appeals (wallet);

-- The community guidelines version each wallet accepted (GUIDELINES_VERSION in shared/safety.ts).
CREATE TABLE safety_acceptances (
  wallet TEXT NOT NULL,
  version INTEGER NOT NULL,
  accepted_at INTEGER NOT NULL,
  PRIMARY KEY (wallet, version)
) WITHOUT ROWID;
