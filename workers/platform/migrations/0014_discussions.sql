-- Discussions (workstream: discussions). ADR 0016, research notes threaded-discussions-on-d1.md,
-- trending-ranking.md and r2-media-safety.md.
--
-- Off-chain app data. One `posts` table holds posts, comments and replies (adjacency list:
-- parent_id + root_id + depth, depth capped at 4). Counters live on the post and change in the
-- same db.batch as the row they count, so a page never needs COUNT or GROUP BY.

CREATE TABLE IF NOT EXISTS posts (
  seq INTEGER PRIMARY KEY,                -- stable rowid: the FTS row and the search cursor
  id TEXT NOT NULL UNIQUE,                -- ULID: time-ordered, so `id > x` means newer
  author TEXT NOT NULL,
  scope_kind TEXT NOT NULL,               -- public | community
  scope_id TEXT NOT NULL DEFAULT '',      -- '' for public
  root_id TEXT NOT NULL,                  -- the post at depth 0 (its own id for a post)
  parent_id TEXT,                         -- NULL for a post
  depth INTEGER NOT NULL DEFAULT 0,       -- 0..4
  reply_to TEXT,                          -- wallet answered when a reply was flattened at depth 4
  quote_id TEXT,                          -- a quote post: the post it quotes
  body TEXT NOT NULL,                     -- plain text; '' after delete or removal
  attachments TEXT NOT NULL DEFAULT '[]', -- JSON array of media ids
  ticket_ref TEXT,                        -- Ticket PDA the author owns (checked against tickets)
  round_ref TEXT,                         -- Round address (checked against rounds)
  client_id TEXT,                         -- the app's id for this submit (double-submit guard)
  reply_count INTEGER NOT NULL DEFAULT 0,     -- direct replies
  comment_count INTEGER NOT NULL DEFAULT 0,   -- every reply in the thread (posts only)
  reaction_count INTEGER NOT NULL DEFAULT 0,
  reaction_counts TEXT NOT NULL DEFAULT '{}', -- JSON {kind: n}
  repost_count INTEGER NOT NULL DEFAULT 0,    -- reposts + quotes
  bookmark_count INTEGER NOT NULL DEFAULT 0,
  report_count INTEGER NOT NULL DEFAULT 0,    -- written by moderation
  held INTEGER NOT NULL DEFAULT 0,            -- 1: waiting for a moderator, author-only
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted_at INTEGER,                         -- tombstone by the author
  removed_at INTEGER,                         -- tombstone by moderation (restorable)
  removed_body TEXT                           -- kept for restore and appeals, never served
);
-- Feeds: posts only (partial index, so replies don't pay for it).
CREATE INDEX IF NOT EXISTS idx_posts_scope ON posts (scope_kind, scope_id, id DESC)
  WHERE parent_id IS NULL;
-- Threads and branches ("load more replies").
CREATE INDEX IF NOT EXISTS idx_posts_parent ON posts (parent_id, id) WHERE parent_id IS NOT NULL;
-- Whole-thread reads: trending's distinct repliers, recounts.
CREATE INDEX IF NOT EXISTS idx_posts_root ON posts (root_id, id);
-- Following tab, duplicate-text check, an author's own posts.
CREATE INDEX IF NOT EXISTS idx_posts_author ON posts (author, id DESC);
-- Double submit: the same client id from the same author is one post.
CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_client ON posts (author, client_id)
  WHERE client_id IS NOT NULL;
-- Trending candidates: recent posts in every scope.
CREATE INDEX IF NOT EXISTS idx_posts_recent_roots ON posts (id) WHERE parent_id IS NULL;
-- Authors with something held or removed lately (left out of trending). Tiny.
CREATE INDEX IF NOT EXISTS idx_posts_flagged ON posts (id, author)
  WHERE held = 1 OR removed_at IS NOT NULL;

-- One reaction per wallet per post; switching kind replaces it.
CREATE TABLE IF NOT EXISTS reactions (
  post_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, wallet)
) WITHOUT ROWID;

-- Plain reposts (a quote is a post with quote_id). One per wallet per post, public posts only.
CREATE TABLE IF NOT EXISTS reposts (
  post_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, wallet)
) WITHOUT ROWID;

-- Private to the owner. Capped at 500 per wallet.
CREATE TABLE IF NOT EXISTS bookmarks (
  wallet TEXT NOT NULL,
  post_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (wallet, post_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_bookmarks_recent ON bookmarks (wallet, created_at DESC, post_id);

-- Trending (48 h, every 5 min) and popular (7 days, hourly): top 100 per scope, rewritten whole.
CREATE TABLE IF NOT EXISTS post_trending (
  kind TEXT NOT NULL,                     -- trending | popular
  scope TEXT NOT NULL,                    -- public | community:<id>
  post_id TEXT NOT NULL,
  score REAL NOT NULL,
  computed_at INTEGER NOT NULL,
  PRIMARY KEY (kind, scope, post_id)
) WITHOUT ROWID;

-- Images in R2 (key media/<id>), behind FEATURE_DISCUSSION_IMAGES. Served only through the API.
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,                    -- ULID
  owner TEXT NOT NULL,
  post_id TEXT,                           -- NULL until a post attaches it
  mime TEXT NOT NULL,                     -- image/webp | image/png | image/jpeg
  bytes INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'live',    -- live | removed (hidden, deleted after retention)
  created_at INTEGER NOT NULL,
  removed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_media_owner ON media (owner, created_at);
CREATE INDEX IF NOT EXISTS idx_media_orphans ON media (created_at) WHERE post_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_media_removed ON media (removed_at) WHERE status = 'removed';

-- One row: total bytes stored, for the global 8 GB stop.
CREATE TABLE IF NOT EXISTS media_usage (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  bytes INTEGER NOT NULL
);
INSERT OR IGNORE INTO media_usage (id, bytes) VALUES (1, 0);

-- Full-text search over public, visible posts. A plain FTS5 table (not external content):
-- triggers add a row only when a post is searchable and drop it by rowid, which is safe even when
-- the row was never indexed. Derived data: `wrangler d1 export` can't export virtual tables, so
-- drop it before an export and rebuild with the INSERT at the bottom of this file.
CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5 (
  body,
  post_id UNINDEXED,
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS posts_fts_ai AFTER INSERT ON posts
WHEN new.scope_kind = 'public' AND new.held = 0 AND new.deleted_at IS NULL
  AND new.removed_at IS NULL AND new.body != ''
BEGIN
  INSERT INTO posts_fts (rowid, body, post_id) VALUES (new.seq, new.body, new.id);
END;

CREATE TRIGGER IF NOT EXISTS posts_fts_au AFTER UPDATE OF body, held, deleted_at, removed_at ON posts
BEGIN
  DELETE FROM posts_fts WHERE rowid = old.seq;
  INSERT INTO posts_fts (rowid, body, post_id)
  SELECT new.seq, new.body, new.id
  WHERE new.scope_kind = 'public' AND new.held = 0 AND new.deleted_at IS NULL
    AND new.removed_at IS NULL AND new.body != '';
END;

CREATE TRIGGER IF NOT EXISTS posts_fts_ad AFTER DELETE ON posts
BEGIN
  DELETE FROM posts_fts WHERE rowid = old.seq;
END;

-- Rebuild (no-op on a fresh database):
INSERT INTO posts_fts (rowid, body, post_id)
SELECT seq, body, id FROM posts
WHERE scope_kind = 'public' AND held = 0 AND deleted_at IS NULL AND removed_at IS NULL
  AND body != '' AND seq NOT IN (SELECT rowid FROM posts_fts);
