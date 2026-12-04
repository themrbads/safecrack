// Owned by workstream: profiles-stats. Drizzle mirror of migrations/0007_profiles.sql, for typed
// reads elsewhere (leaderboards reads profiles.hide_from_boards). Writes go through
// src/profiles/store.ts so the handle rules and the cache stay in one place.
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const profiles = sqliteTable("profiles", {
  wallet: text("wallet").primaryKey(),
  handle: text("handle").unique(),
  handleKey: text("handle_key").unique(),
  displayName: text("display_name"),
  bio: text("bio"),
  avatar: text("avatar").notNull(),
  walletVisibility: text("wallet_visibility").notNull(),
  profileVisibility: text("profile_visibility").notNull(),
  hideFromBoards: integer("hide_from_boards").notNull(),
  handleChangedAt: integer("handle_changed_at"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const handleHistory = sqliteTable("handle_history", {
  handleKey: text("handle_key").primaryKey(),
  handle: text("handle").notNull(),
  wallet: text("wallet").notNull(),
  releasedAt: integer("released_at").notNull(),
});
