-- notifications: inbox, idempotency keys, preferences, Web Push subscriptions and outbox.
-- Conventions as in 0002: unix seconds, base58 wallets, booleans 0/1.
-- Design notes: docs/research/notification-architecture.md, docs/adr/0014-notification-channels.md.

-- One inbox row per notification, or per group of them (group_key). While a group row is unread,
-- more events with the same group_key bump `count` instead of adding rows.
CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wallet TEXT NOT NULL,
  kind TEXT NOT NULL,
  group_key TEXT NOT NULL,
  actor TEXT,
  ref_type TEXT,
  ref_id TEXT,
  data TEXT,
  count INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX idx_notifications_inbox ON notifications (wallet, updated_at);
CREATE UNIQUE INDEX ux_notifications_open_group ON notifications (wallet, group_key)
  WHERE read_at IS NULL;

-- Idempotency: one row per (recipient, dedupeKey) ever delivered. notify() inserts here first;
-- a second call with the same key changes nothing. Pruned with the inbox after 90 days.
CREATE TABLE notification_keys (
  wallet TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (wallet, dedupe_key)
) WITHOUT ROWID;
CREATE INDEX idx_notification_keys_created ON notification_keys (created_at);

-- Daily per-recipient counters. Written only when something is suppressed by the cap, or when a
-- push is queued, so a quiet player costs no writes.
CREATE TABLE notification_counters (
  wallet TEXT NOT NULL,
  day INTEGER NOT NULL,          -- unix day (secs / 86400)
  pushes INTEGER NOT NULL DEFAULT 0,
  suppressed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (wallet, day)
) WITHOUT ROWID;

-- Overrides of the kind defaults (packages/shared/src/notifications.ts KIND_SPECS).
CREATE TABLE notification_prefs (
  wallet TEXT NOT NULL,
  kind TEXT NOT NULL,
  channel TEXT NOT NULL,         -- inapp | push | email
  enabled INTEGER NOT NULL,
  PRIMARY KEY (wallet, kind, channel)
) WITHOUT ROWID;

CREATE TABLE notification_settings (
  wallet TEXT PRIMARY KEY,
  quiet_start INTEGER,
  quiet_end INTEGER,
  tz_offset INTEGER NOT NULL DEFAULT 0,
  digest INTEGER NOT NULL DEFAULT 0,
  paused_until INTEGER,
  show_previews INTEGER NOT NULL DEFAULT 0,
  new_vault TEXT NOT NULL DEFAULT 'off',
  last_digest_at INTEGER,
  updated_at INTEGER NOT NULL
);

-- Per-subject switches set from a player's or community's own screen:
-- mode 'mute' (nothing from them) or 'bell' (alerts for their perfect tickets and new posts).
CREATE TABLE notification_subjects (
  wallet TEXT NOT NULL,
  subject_type TEXT NOT NULL,    -- player | community
  subject_id TEXT NOT NULL,
  mode TEXT NOT NULL,            -- mute | bell
  created_at INTEGER NOT NULL,
  PRIMARY KEY (wallet, subject_type, subject_id)
) WITHOUT ROWID;
CREATE INDEX idx_notification_subjects_bell ON notification_subjects (subject_type, subject_id, mode);

-- Web Push (RFC 8030). The endpoint URL is a secret capability: never logged.
CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  wallet TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at INTEGER NOT NULL,
  last_ok_at INTEGER,
  fail_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_push_subscriptions_wallet ON push_subscriptions (wallet);

-- Pushes waiting to go out. Drained by the PushSender Durable Object alarm (cron as fallback).
CREATE TABLE push_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint TEXT NOT NULL,
  payload TEXT NOT NULL,         -- JSON {title, body, url, tag}
  urgent INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_push_outbox_due ON push_outbox (urgent DESC, next_at);

-- Cursors and windows for the notification jobs (weekly summary, retention, new-vault windows).
CREATE TABLE notification_jobs (
  name TEXT PRIMARY KEY,
  cursor TEXT,
  period TEXT,
  status TEXT,
  updated_at INTEGER NOT NULL
);
