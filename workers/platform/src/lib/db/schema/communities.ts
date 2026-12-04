// Owned by workstream: communities. Drizzle mirror of migrations/0015_communities.sql and
// 0017_communities_features.sql.
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const communities = sqliteTable(
  "communities",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    image: text("image"),
    visibility: text("visibility").notNull().default("public"),
    joinMode: text("join_mode").notNull().default("open"),
    tags: text("tags").notNull().default("[]"),
    kind: text("kind").notNull().default("player"),
    verifiedCreator: integer("verified_creator").notNull().default(0),
    owner: text("owner").notNull(),
    rules: text("rules").notNull().default("[]"),
    rulesVersion: integer("rules_version").notNull().default(1),
    memberCount: integer("member_count").notNull().default(0),
    pendingCount: integer("pending_count").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    lastActiveAt: integer("last_active_at").notNull(),
    archivedAt: integer("archived_at"),
    removedAt: integer("removed_at"),
    removedBy: text("removed_by"),
    takedownArchived: integer("takedown_archived").notNull().default(0),
    slugKey: text("slug_key"),
  },
  (t) => [
    uniqueIndex("idx_communities_slug_key").on(t.slugKey),
    index("idx_communities_owner").on(t.owner),
    index("idx_communities_last_active").on(t.lastActiveAt),
    index("idx_communities_members").on(t.visibility, t.archivedAt, t.memberCount),
  ],
);

export const communityMembers = sqliteTable(
  "community_members",
  {
    communityId: text("community_id")
      .notNull()
      .references(() => communities.id),
    wallet: text("wallet").notNull(),
    role: text("role").notNull().default("member"),
    status: text("status").notNull(),
    joinedAt: integer("joined_at"),
    updatedAt: integer("updated_at").notNull(),
    notifyPref: text("notify_pref").notNull().default("announcements"),
    rulesAccepted: integer("rules_accepted").notNull().default(0),
    invitedBy: text("invited_by"),
  },
  (t) => [
    primaryKey({ columns: [t.communityId, t.wallet] }),
    index("idx_community_members_wallet").on(t.wallet, t.status),
    index("idx_community_members_list").on(t.communityId, t.status, t.joinedAt),
  ],
);

export const communityInvites = sqliteTable(
  "community_invites",
  {
    code: text("code").primaryKey(),
    communityId: text("community_id")
      .notNull()
      .references(() => communities.id),
    createdBy: text("created_by").notNull(),
    maxUses: integer("max_uses").notNull(),
    uses: integer("uses").notNull().default(0),
    expiresAt: integer("expires_at").notNull(),
    revokedAt: integer("revoked_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_community_invites_community").on(t.communityId, t.createdAt),
    index("idx_community_invites_creator").on(t.createdBy, t.createdAt),
  ],
);

export const communityTransfers = sqliteTable("community_transfers", {
  communityId: text("community_id")
    .primaryKey()
    .references(() => communities.id),
  fromWallet: text("from_wallet").notNull(),
  toWallet: text("to_wallet").notNull(),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
});

export const communityEvents = sqliteTable(
  "community_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    communityId: text("community_id")
      .notNull()
      .references(() => communities.id),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    startsAt: integer("starts_at").notNull(),
    endsAt: integer("ends_at").notNull(),
    host: text("host").notNull(),
    sponsorLabel: text("sponsor_label"),
    sponsorUrl: text("sponsor_url"),
    vaultRef: text("vault_ref"),
    tournamentId: text("tournament_id"),
    pinned: integer("pinned").notNull().default(0),
    roomId: text("room_id"),
    rsvpCount: integer("rsvp_count").notNull().default(0),
    status: text("status").notNull().default("scheduled"),
    remindedAt: integer("reminded_at"),
    reminderCursor: text("reminder_cursor"),
    createdBy: text("created_by").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("idx_community_events_list").on(t.communityId, t.startsAt),
    index("idx_community_events_reminder").on(t.status, t.remindedAt, t.startsAt),
  ],
);

export const eventRsvps = sqliteTable(
  "event_rsvps",
  {
    eventId: integer("event_id")
      .notNull()
      .references(() => communityEvents.id),
    wallet: text("wallet").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.eventId, t.wallet] }),
    index("idx_event_rsvps_wallet").on(t.wallet, t.createdAt),
  ],
);

export const communityAnnouncements = sqliteTable(
  "community_announcements",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    communityId: text("community_id")
      .notNull()
      .references(() => communities.id),
    author: text("author").notNull(),
    text: text("text").notNull(),
    createdAt: integer("created_at").notNull(),
    notifyCursor: text("notify_cursor"),
    notifiedAt: integer("notified_at"),
  },
  (t) => [
    index("idx_community_announcements_list").on(t.communityId, t.id),
    index("idx_community_announcements_pending").on(t.notifiedAt, t.id),
  ],
);

export const communityStats = sqliteTable("community_stats", {
  communityId: text("community_id")
    .primaryKey()
    .references(() => communities.id),
  members: integer("members").notNull().default(0),
  joined7d: integer("joined_7d").notNull().default(0),
  active7d: integer("active_7d").notNull().default(0),
  posts7d: integer("posts_7d").notNull().default(0),
  eventsUpcoming: integer("events_upcoming").notNull().default(0),
  attended7d: integer("attended_7d").notNull().default(0),
  topContributors: text("top_contributors").notNull().default("[]"),
  trendingScore: real("trending_score").notNull().default(0),
  boardRebuiltAt: integer("board_rebuilt_at"),
  computedAt: integer("computed_at").notNull(),
});

export const communityInterests = sqliteTable("community_interests", {
  wallet: text("wallet").primaryKey(),
  tags: text("tags").notNull().default("[]"),
  updatedAt: integer("updated_at").notNull(),
});

export const communityJobState = sqliteTable("community_job_state", {
  name: text("name").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
