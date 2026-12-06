// Owned by workstream: profiles-stats. Drizzle mirror of migrations/0007_profiles.sql and
// 0019_player_stats.sql, for typed reads elsewhere (leaderboards reads player_stats and
// profiles.hide_from_boards). Profile writes go through src/profiles/store.ts so the handle rules
// and the cache stay in one place; the rollup writes stats with raw SQL (batched, guarded).
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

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

export const statsTickets = sqliteTable(
  "stats_tickets",
  {
    ticket: text("ticket").primaryKey(),
    wallet: text("wallet").notNull(),
    round: text("round").notNull(),
    pool: text("pool").notNull(),
    mode: text("mode").notNull(),
    lockTs: integer("lock_ts").notNull(),
    settledAt: integer("settled_at").notNull(),
    void: integer("void").notNull(),
    picks: integer("picks").notNull(),
    resultMask: integer("result_mask"),
    assets: text("assets").notNull(),
    disabledMask: integer("disabled_mask").notNull().default(0),
    condition: text("condition"),
    payout: integer("payout").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_stats_tickets_wallet_lock").on(t.wallet, t.lockTs, t.round, t.ticket)],
);

export const statsRounds = sqliteTable("stats_rounds", {
  round: text("round").primaryKey(),
  tickets: integer("tickets").notNull(),
  pending: integer("pending").notNull(),
  updatedAt: integer("updated_at").notNull(),
  lastTicketRowid: integer("last_ticket_rowid").notNull().default(0),
  revision: integer("revision").notNull().default(0),
});

export const statsRefolds = sqliteTable(
  "stats_refolds",
  {
    wallet: text("wallet").primaryKey(),
    lastLock: integer("last_lock"),
    lastRound: text("last_round"),
    totals: text("totals"),
    version: integer("version").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("idx_stats_refolds_next").on(t.updatedAt, t.wallet)],
);

export const statsCursor = sqliteTable("stats_cursor", {
  name: text("name").primaryKey(),
  lastRowid: integer("last_rowid").notNull(),
  lastSignature: text("last_signature"),
  updatedAt: integer("updated_at").notNull(),
});

export const playerStats = sqliteTable(
  "player_stats",
  {
    wallet: text("wallet").primaryKey(),
    vaults: integer("vaults").notNull(),
    tickets: integer("tickets").notNull(),
    voided: integer("voided").notNull(),
    calls: integer("calls").notNull(),
    correct: integer("correct").notNull(),
    perfect: integer("perfect").notNull(),
    solCalls: integer("sol_calls").notNull(),
    solCorrect: integer("sol_correct").notNull(),
    btcCalls: integer("btc_calls").notNull(),
    btcCorrect: integer("btc_correct").notNull(),
    yesCalls: integer("yes_calls").notNull(),
    noCalls: integer("no_calls").notNull(),
    currentStreak: integer("current_streak").notNull(),
    bestStreak: integer("best_streak").notNull(),
    bestRound: text("best_round"),
    bestScore: integer("best_score"),
    payout: integer("payout").notNull(),
    firstPlayedAt: integer("first_played_at"),
    lastPlayedAt: integer("last_played_at"),
    /** JSON PlayerTotals (packages/shared/src/stats.ts). */
    totals: text("totals").notNull(),
    /** JSON StatsSummary (src/profiles/summary.ts). */
    summary: text("summary").notNull(),
    version: integer("version").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("idx_player_stats_last_played_at").on(t.lastPlayedAt)],
);

export const playerStatsDaily = sqliteTable(
  "player_stats_daily",
  {
    wallet: text("wallet").notNull(),
    day: text("day").notNull(),
    tickets: integer("tickets").notNull(),
    calls: integer("calls").notNull(),
    correct: integer("correct").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.wallet, t.day] })],
);
