// Owned by workstream: moderation. Drizzle mirrors of the safety migrations.
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const blocks = sqliteTable(
  "blocks",
  {
    blocker: text("blocker").notNull(),
    blocked: text("blocked").notNull(),
    blockRef: text("block_ref"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.blocker, t.blocked] }),
    index("idx_blocks_blocked").on(t.blocked, t.blocker),
    uniqueIndex("idx_blocks_ref").on(t.blocker, t.blockRef),
  ],
);

export const moderators = sqliteTable("moderators", {
  wallet: text("wallet").primaryKey(),
  role: text("role").notNull(),
  addedBy: text("added_by").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const modPauses = sqliteTable("mod_pauses", {
  wallet: text("wallet").primaryKey(),
  until: integer("until").notNull(),
  reason: text("reason").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const sanctions = sqliteTable(
  "sanctions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    wallet: text("wallet").notNull(),
    scope: text("scope").notNull(),
    kind: text("kind").notNull(),
    reason: text("reason").notNull(),
    note: text("note"),
    targetKind: text("target_kind"),
    targetId: text("target_id"),
    snapshot: text("snapshot"),
    issuedBy: text("issued_by").notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at"),
    liftedAt: integer("lifted_at"),
    liftedBy: text("lifted_by"),
  },
  (t) => [
    index("idx_sanctions_wallet").on(t.wallet, t.liftedAt, t.expiresAt),
    index("idx_sanctions_scope_time").on(t.scope, t.createdAt),
    index("idx_sanctions_target").on(t.targetKind, t.targetId),
  ],
);

export const reports = sqliteTable(
  "reports",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    reporter: text("reporter").notNull(),
    targetKind: text("target_kind").notNull(),
    targetId: text("target_id").notNull(),
    scope: text("scope").notNull(),
    reason: text("reason").notNull(),
    note: text("note"),
    snapshot: text("snapshot"),
    weight: real("weight").notNull(),
    status: text("status").notNull().default("open"),
    handledBy: text("handled_by"),
    handledAt: integer("handled_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_reports_reporter_target").on(t.reporter, t.targetKind, t.targetId),
    index("idx_reports_target_time").on(t.targetKind, t.targetId, t.createdAt),
    index("idx_reports_reporter_time").on(t.reporter, t.createdAt),
    index("idx_reports_handled").on(t.status, t.handledAt),
  ],
);

export const reportTargets = sqliteTable(
  "report_targets",
  {
    targetKind: text("target_kind").notNull(),
    targetId: text("target_id").notNull(),
    scope: text("scope").notNull(),
    author: text("author"),
    status: text("status").notNull().default("open"),
    openReports: integer("open_reports").notNull().default(0),
    weight: real("weight").notNull().default(0),
    held: integer("held").notNull().default(0),
    labels: text("labels"),
    snapshot: text("snapshot"),
    firstAt: integer("first_at").notNull(),
    lastAt: integer("last_at").notNull(),
    handledBy: text("handled_by"),
    handledAt: integer("handled_at"),
  },
  (t) => [
    primaryKey({ columns: [t.targetKind, t.targetId] }),
    index("idx_report_targets_queue").on(t.status, t.scope, t.weight, t.firstAt),
  ],
);

export const reporterStats = sqliteTable("reporter_stats", {
  wallet: text("wallet").primaryKey(),
  actioned: integer("actioned").notNull().default(0),
  dismissed: integer("dismissed").notNull().default(0),
  flagged: integer("flagged").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
});

export const modLog = sqliteTable(
  "mod_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    targetKind: text("target_kind").notNull(),
    targetId: text("target_id").notNull(),
    targetWallet: text("target_wallet"),
    scope: text("scope").notNull(),
    reason: text("reason").notNull(),
    note: text("note"),
    sanctionId: integer("sanction_id"),
    undoOf: integer("undo_of"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_mod_log_scope").on(t.scope, t.id),
    index("idx_mod_log_actor_time").on(t.actor, t.createdAt),
    index("idx_mod_log_time").on(t.createdAt),
  ],
);

export const appeals = sqliteTable(
  "appeals",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    sanctionId: integer("sanction_id").notNull().unique(),
    wallet: text("wallet").notNull(),
    scope: text("scope").notNull(),
    text: text("text").notNull(),
    status: text("status").notNull().default("open"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: integer("reviewed_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_appeals_queue").on(t.status, t.scope, t.id),
    index("idx_appeals_wallet").on(t.wallet),
  ],
);

export const safetyAcceptances = sqliteTable(
  "safety_acceptances",
  {
    wallet: text("wallet").notNull(),
    version: integer("version").notNull(),
    acceptedAt: integer("accepted_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.wallet, t.version] })],
);
