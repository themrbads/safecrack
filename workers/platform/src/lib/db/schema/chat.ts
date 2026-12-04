// Owned by workstream: chat. Drizzle mirror of migrations/0013_chat.sql and 0023_chat_dm_pairs.sql.
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const chatRooms = sqliteTable(
  "chat_rooms",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    ref: text("ref"),
    title: text("title"),
    readOnly: integer("read_only").notNull().default(0),
    status: text("status").notNull().default("open"),
    closesAt: integer("closes_at"),
    meta: text("meta"),
    headSeq: integer("head_seq").notNull().default(0),
    lastMessageAt: integer("last_message_at"),
    pinnedText: text("pinned_text"),
    pinnedAt: integer("pinned_at"),
    pruneAt: integer("prune_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("idx_chat_rooms_kind").on(t.kind, t.status)],
);

export const chatMembers = sqliteTable(
  "chat_members",
  {
    roomId: text("room_id").notNull(),
    wallet: text("wallet").notNull(),
    role: text("role").notNull().default("member"),
    status: text("status").notNull().default("active"),
    lastReadSeq: integer("last_read_seq").notNull().default(0),
    invitedBy: text("invited_by"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.roomId, t.wallet] }),
    index("idx_chat_members_wallet").on(t.wallet, t.status),
    index("idx_chat_members_invited_by").on(t.invitedBy, t.createdAt),
  ],
);

export const chatRequests = sqliteTable(
  "chat_requests",
  {
    sender: text("sender").notNull(),
    recipient: text("recipient").notNull(),
    roomId: text("room_id").notNull(),
    status: text("status").notNull(),
    attempts: integer("attempts").notNull().default(1),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sender, t.recipient] }),
    index("idx_chat_requests_recipient").on(t.recipient, t.status, t.createdAt),
    index("idx_chat_requests_sender").on(t.sender, t.createdAt),
  ],
);

export const chatGroups = sqliteTable(
  "chat_groups",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    about: text("about"),
    memberCount: integer("member_count").notNull().default(1),
    scopeKind: text("scope_kind"),
    scopeRef: text("scope_ref"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("idx_chat_groups_owner").on(t.owner)],
);

export const chatSettings = sqliteTable("chat_settings", {
  wallet: text("wallet").primaryKey(),
  readReceipts: integer("read_receipts").notNull().default(1),
  updatedAt: integer("updated_at").notNull(),
});

export const chatDmPairs = sqliteTable(
  "chat_dm_pairs",
  {
    a: text("a").notNull(),
    b: text("b").notNull(),
    roomId: text("room_id").notNull().unique(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.a, t.b] })],
);
