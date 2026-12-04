// Owned by workstream: communities. Drizzle mirror of migrations/0015_communities.sql.
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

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
  },
  (t) => [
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
