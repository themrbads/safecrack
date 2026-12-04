// Owned by workstream: platform-core. Drizzle mirror of migrations/0002_platform_core.sql.
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const players = sqliteTable("players", {
  wallet: text("wallet").primaryKey(),
  createdAt: integer("created_at").notNull(),
  lastSeen: integer("last_seen").notNull(),
});

export const authNonces = sqliteTable(
  "auth_nonces",
  {
    nonce: text("nonce").primaryKey(),
    wallet: text("wallet").notNull(),
    domain: text("domain").notNull(),
    issuedAt: integer("issued_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    usedAt: integer("used_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_auth_nonces_expires_at").on(t.expiresAt)],
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    wallet: text("wallet")
      .notNull()
      .references(() => players.wallet),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    lastSeen: integer("last_seen").notNull(),
  },
  (t) => [
    index("idx_sessions_wallet").on(t.wallet),
    index("idx_sessions_expires_at").on(t.expiresAt),
  ],
);

export const feedback = sqliteTable(
  "feedback",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    wallet: text("wallet").notNull(),
    rounds: integer("rounds").notNull(),
    answer: text("answer").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_feedback_created_at").on(t.createdAt)],
);
