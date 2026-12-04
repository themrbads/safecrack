-- chat (workstream: chat, ADR 0015). Room metadata, members, read markers, DM requests, groups.
-- Messages are NOT here: each room's ChatRoom Durable Object keeps them in its own SQLite.
-- D1 gets room heads (`head_seq`, `last_message_at`) and read markers in batches of at most one
-- write per room or member per 30 s, so D1 writes stay in the thousands a day.
-- Conventions as ADR 0002: unix seconds, base58 wallets as TEXT, booleans 0/1.
-- Mirror: src/lib/db/schema/chat.ts.

CREATE TABLE chat_rooms (
  id TEXT PRIMARY KEY,                    -- roomIdFor(kind, ref): global, vault:<pool>, dm:<a>:<b> ...
  kind TEXT NOT NULL,                     -- global|vault|asset|tournament|community|group|dm
  ref TEXT,                               -- pool, symbol, tournament/community/group id, "a:b"
  title TEXT,
  read_only INTEGER NOT NULL DEFAULT 0,   -- set by the room's owner (tournament announcements)
  status TEXT NOT NULL DEFAULT 'open',    -- open | locked (vault after lock) | closed
  closes_at INTEGER,                      -- vault: settlement + 10 min, then the room clears
  meta TEXT,                              -- JSON, kind-specific (vault: roundId, pot)
  head_seq INTEGER NOT NULL DEFAULT 0,    -- last message seq, batched from the room
  last_message_at INTEGER,
  pinned_text TEXT,                       -- latest pinned announcement
  pinned_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_chat_rooms_kind ON chat_rooms (kind, status);

-- Who belongs to a room and how far they've read. Public rooms get a row the first time a
-- signed-in player reads them (for unread counts); DM and group rows decide access.
CREATE TABLE chat_members (
  room_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',    -- owner | admin | member
  status TEXT NOT NULL DEFAULT 'active',  -- active | invited | request | declined | left | removed
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  invited_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, wallet)
);
CREATE INDEX idx_chat_members_wallet ON chat_members (wallet, status);
CREATE INDEX idx_chat_members_invited_by ON chat_members (invited_by, created_at);

-- One row per (sender, recipient) pair: the DM request step (F5.2.19, ADR on DM requests).
CREATE TABLE chat_requests (
  sender TEXT NOT NULL,
  recipient TEXT NOT NULL,
  room_id TEXT NOT NULL,
  status TEXT NOT NULL,                   -- pending | accepted | declined
  attempts INTEGER NOT NULL DEFAULT 1,    -- requests ever sent to this recipient (max 3)
  created_at INTEGER NOT NULL,            -- time of the latest attempt
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (sender, recipient)
);
CREATE INDEX idx_chat_requests_recipient ON chat_requests (recipient, status, created_at);
CREATE INDEX idx_chat_requests_sender ON chat_requests (sender, created_at);

-- Small private groups (F5.2.23 to 30). Room id is group:<id>.
CREATE TABLE chat_groups (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  about TEXT,
  member_count INTEGER NOT NULL DEFAULT 1,
  scope_kind TEXT,                        -- F5.2.30 hook: 'team' | 'tournament' (Wave 4)
  scope_ref TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_chat_groups_owner ON chat_groups (owner);

-- Per-player chat switches. No row = defaults.
CREATE TABLE chat_settings (
  wallet TEXT PRIMARY KEY,
  read_receipts INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
