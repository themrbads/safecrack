-- chat review fixes (workstream: chat, ADR 0015). DM room ids are opaque now, so the two wallets
-- of a DM live here and nowhere in a URL, a log line, a notification or a room id.
-- `a` < `b` (sorted), so both sides find the same row.
CREATE TABLE chat_dm_pairs (
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  room_id TEXT NOT NULL UNIQUE,           -- dm:<24 hex>
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b)
);

-- Rooms with something the retention job must prune (a removed message's original text, held
-- messages). Set by the room when it removes or holds one; the `message` adapter's prune reads it.
ALTER TABLE chat_rooms ADD COLUMN prune_at INTEGER;
CREATE INDEX idx_chat_rooms_prune ON chat_rooms (prune_at) WHERE prune_at IS NOT NULL;

-- Group invites expire after 14 days (created_at is the invite time).
CREATE INDEX idx_chat_members_invites ON chat_members (status, created_at) WHERE status = 'invited';
