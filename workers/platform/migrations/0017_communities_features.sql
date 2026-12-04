-- communities: invites, ownership transfers, events and RSVPs, announcements, stats, interests,
-- job state, and the ten starter communities (docs/roadmap/briefs/communities.md, ADR 0018).
-- Mirror: src/lib/db/schema/communities.ts. The seed at the bottom is idempotent (INSERT OR IGNORE).

-- Look-alike key of the slug (skeleton() in packages/shared/src/communities.ts): "s0l" and "sol"
-- can't both exist.
ALTER TABLE communities ADD COLUMN slug_key TEXT;
CREATE UNIQUE INDEX idx_communities_slug_key ON communities (slug_key);

-- A moderation takedown (adapter remove) sets archived_at and these two; only moderation can
-- restore it. A plain archived_at is the owner's own choice, which the owner can undo (if they
-- still have room under the 3-owned limit).
ALTER TABLE communities ADD COLUMN removed_at INTEGER;
ALTER TABLE communities ADD COLUMN removed_by TEXT;
ALTER TABLE communities ADD COLUMN takedown_archived INTEGER NOT NULL DEFAULT 0;

CREATE TABLE community_invites (
  code TEXT PRIMARY KEY,                       -- 10 random base32 chars, /c/<slug>?invite=<code>
  community_id TEXT NOT NULL REFERENCES communities (id),
  created_by TEXT NOT NULL,
  max_uses INTEGER NOT NULL,
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_community_invites_community ON community_invites (community_id, created_at DESC);
CREATE INDEX idx_community_invites_creator ON community_invites (created_by, created_at);

-- One open ownership offer per community; the new owner accepts it (or it expires in 7 days).
CREATE TABLE community_transfers (
  community_id TEXT PRIMARY KEY REFERENCES communities (id),
  from_wallet TEXT NOT NULL,
  to_wallet TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE community_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  community_id TEXT NOT NULL REFERENCES communities (id),
  kind TEXT NOT NULL,                          -- discussion | special_prediction | tournament |
                                               -- competition | campaign | vault_announcement
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',        -- up to 500
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  host TEXT NOT NULL,                          -- wallet hosting it (creator-hosted events)
  sponsor_label TEXT,                          -- text only, no payment
  sponsor_url TEXT,                            -- https only
  vault_ref TEXT,                              -- pool or round address for vault announcements
  tournament_id TEXT,                          -- set once tournaments (Wave 4) exist
  pinned INTEGER NOT NULL DEFAULT 0,
  room_id TEXT,                                -- chat room for live discussion events
  rsvp_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'scheduled',    -- scheduled | cancelled
  reminded_at INTEGER,                         -- 15-minute reminder finished
  reminder_cursor TEXT,                        -- last wallet notified while paging RSVPs
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_community_events_list ON community_events (community_id, starts_at);
CREATE INDEX idx_community_events_reminder ON community_events (status, reminded_at, starts_at);

CREATE TABLE event_rsvps (
  event_id INTEGER NOT NULL REFERENCES community_events (id),
  wallet TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (event_id, wallet)
) WITHOUT ROWID;
CREATE INDEX idx_event_rsvps_wallet ON event_rsvps (wallet, created_at);

-- Announcements fan out to members in pages from the cron job (5,000 members can't be notified
-- inside one request). notify_cursor is the last wallet done; notified_at marks the end.
CREATE TABLE community_announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  community_id TEXT NOT NULL REFERENCES communities (id),
  author TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  notify_cursor TEXT,
  notified_at INTEGER
);
CREATE INDEX idx_community_announcements_list ON community_announcements (community_id, id DESC);
CREATE INDEX idx_community_announcements_pending ON community_announcements (notified_at, id);

-- Written by the stats job every 15 minutes, only for communities with recent activity.
CREATE TABLE community_stats (
  community_id TEXT PRIMARY KEY REFERENCES communities (id),
  members INTEGER NOT NULL DEFAULT 0,
  joined_7d INTEGER NOT NULL DEFAULT 0,
  active_7d INTEGER NOT NULL DEFAULT 0,        -- distinct posters and chatters in 7 days
  posts_7d INTEGER NOT NULL DEFAULT 0,
  events_upcoming INTEGER NOT NULL DEFAULT 0,
  attended_7d INTEGER NOT NULL DEFAULT 0,      -- RSVPs to events that started in 7 days
  top_contributors TEXT NOT NULL DEFAULT '[]', -- JSON [{wallet, score}] by reaction-weighted posts
  trending_score REAL NOT NULL DEFAULT 0,
  board_rebuilt_at INTEGER,                    -- community leaderboard (leaderboards' engine)
  computed_at INTEGER NOT NULL
);

-- Interest chips (up to 5 tags) chosen at onboarding or on the discover page.
CREATE TABLE community_interests (
  wallet TEXT PRIMARY KEY,
  tags TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);

-- Small key/value state for the jobs: cursors, the trending top 50 (one JSON row), the daily
-- leaderboard rebuild counter.
CREATE TABLE community_job_state (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- ---------- the ten starter communities (F5.3.01 to 10) ----------
-- Owned by the system wallet (all ones, not a real key). Moderators are the ADMIN_WALLETS list,
-- which moderation checks before any community policy. Counters start at 0.
INSERT OR IGNORE INTO communities
  (id, slug, name, description, image, visibility, join_mode, tags, kind, owner, rules,
   created_at, updated_at, last_active_at)
VALUES
  ('sol', 'sol', 'SOL Community',
   'Everything about calling SOL: the moves, the levels, the vaults where SOL decided it.',
   'crest-0', 'public', 'open', '["sol","solana","strategy"]', 'starter',
   '11111111111111111111111111111111',
   '["Talk about SOL and the SOL calls in vaults.","Share how you read a move, not just the result.","No shilling tokens or asking for money.","Be kind to people who called it wrong."]',
   1764806400, 1764806400, 1764806400),
  ('btc', 'btc', 'BTC Community',
   'For players who watch BTC: calls, levels and the vaults where BTC moved the pot.',
   'crest-1', 'public', 'open', '["btc","strategy"]', 'starter',
   '11111111111111111111111111111111',
   '["Talk about BTC and the BTC calls in vaults.","Explain your reasoning when you can.","No shilling tokens or asking for money.","Be kind to people who called it wrong."]',
   1764806400, 1764806400, 1764806400),
  ('beginners', 'safecrack-beginners', 'Safecrack Beginners',
   'New here? Ask anything about vaults, tickets, calls and how the pot works.',
   'crest-2', 'public', 'open', '["beginners","education"]', 'starter',
   '11111111111111111111111111111111',
   '["No question is too basic.","Answer kindly or let someone else answer.","Never ask for or share a seed phrase or private key.","Play-USDC on devnet has no real value. Nobody here sells it."]',
   1764806400, 1764806400, 1764806400),
  ('ta', 'technical-analysis', 'Technical Analysis',
   'Charts, levels and indicators, and whether they actually help you call a vault.',
   'crest-3', 'public', 'open', '["technical-analysis","strategy","sol","btc"]', 'starter',
   '11111111111111111111111111111111',
   '["Post the chart or the level you are talking about.","Say what would prove you wrong.","No paid signal groups or referral links."]',
   1764806400, 1764806400, 1764806400),
  ('competitive', 'competitive-prediction', 'Competitive Prediction Players',
   'For players chasing perfect tickets, streaks and the top of the boards.',
   'crest-4', 'public', 'open', '["competitive","strategy","tournaments"]', 'starter',
   '11111111111111111111111111111111',
   '["Trash talk stays friendly.","No sharing accounts or farming with several wallets.","Results come from the chain, so no arguing about who won."]',
   1764806400, 1764806400, 1764806400),
  ('nigeria', 'nigerian-safecrack', 'Nigerian Safecrack Community',
   'For players in Nigeria and anyone who loves the Naija crew. Open to everyone, anywhere.',
   'crest-5', 'public', 'open', '["nigeria","local"]', 'starter',
   '11111111111111111111111111111111',
   '["Everyone is welcome, wherever you are.","English and Pidgin both fine.","No scams, no ''send me and I go double am''.","Respect people and their calls."]',
   1764806400, 1764806400, 1764806400),
  ('defi', 'defi', 'DeFi Community',
   'DeFi talk for prediction players: oracles, on-chain pots, and how markets price risk.',
   'crest-6', 'public', 'open', '["defi","solana"]', 'starter',
   '11111111111111111111111111111111',
   '["Stay on DeFi and how it touches Safecrack.","No token shilling or airdrop farming links.","Never share keys or seed phrases."]',
   1764806400, 1764806400, 1764806400),
  ('solana', 'solana-ecosystem', 'Solana Ecosystem',
   'News and builds from across Solana, and what they mean for players here.',
   'crest-7', 'public', 'open', '["solana","news"]', 'starter',
   '11111111111111111111111111111111',
   '["Link the source for news.","No token shilling.","Keep it about Solana."]',
   1764806400, 1764806400, 1764806400),
  ('tournaments', 'tournament-players', 'Tournament Players',
   'Find tournaments, team up, and talk about brackets and results.',
   'crest-8', 'public', 'open', '["tournaments","competitive"]', 'starter',
   '11111111111111111111111111111111',
   '["Post tournament links and times.","Respect results; they come from the chain.","No account sharing."]',
   1764806400, 1764806400, 1764806400),
  ('creators', 'creator-communities', 'Creator Communities',
   'The directory of communities run by creators. Find one, or ask how to start your own.',
   'crest-9', 'public', 'open', '["creators"]', 'starter',
   '11111111111111111111111111111111',
   '["Creators can share their community here once.","No paid groups or signal selling.","Be honest about who you are."]',
   1764806400, 1764806400, 1764806400);

-- No member row for the system owner: it never acts as a player, and members lists and counts
-- stay real.

UPDATE communities SET slug_key = 'sol' WHERE slug = 'sol' AND slug_key IS NULL;
UPDATE communities SET slug_key = 'btc' WHERE slug = 'btc' AND slug_key IS NULL;
UPDATE communities SET slug_key = 'safecrackbeglnners' WHERE slug = 'safecrack-beginners' AND slug_key IS NULL;
UPDATE communities SET slug_key = 'technlcalanalysls' WHERE slug = 'technical-analysis' AND slug_key IS NULL;
UPDATE communities SET slug_key = 'competltlvepredlctlon' WHERE slug = 'competitive-prediction' AND slug_key IS NULL;
UPDATE communities SET slug_key = 'nlgerlansafecrack' WHERE slug = 'nigerian-safecrack' AND slug_key IS NULL;
UPDATE communities SET slug_key = 'defl' WHERE slug = 'defi' AND slug_key IS NULL;
UPDATE communities SET slug_key = 'solanaecosystem' WHERE slug = 'solana-ecosystem' AND slug_key IS NULL;
UPDATE communities SET slug_key = 'toumamentplayers' WHERE slug = 'tournament-players' AND slug_key IS NULL;
UPDATE communities SET slug_key = 'creatorcommunltles' WHERE slug = 'creator-communities' AND slug_key IS NULL;
