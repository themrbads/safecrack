// Owned by workstream: sharing-growth. Drizzle mirror of migrations/0025_sharing_referrals.sql.
import { blob, index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const shareCards = sqliteTable(
  "share_cards",
  {
    id: text("id").primaryKey(),
    png: blob("png").notNull(),
    bytes: integer("bytes").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_share_cards_created_at").on(t.createdAt)],
);

export const referralCampaigns = sqliteTable("referral_campaigns", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  startsAt: integer("starts_at").notNull(),
  endsAt: integer("ends_at"),
  dailyCap: integer("daily_cap"),
  totalCap: integer("total_cap"),
  createdAt: integer("created_at").notNull(),
});

export const referralCodes = sqliteTable("referral_codes", {
  code: text("code").primaryKey(),
  wallet: text("wallet").notNull(),
  campaign: text("campaign").references(() => referralCampaigns.id),
  createdAt: integer("created_at").notNull(),
});

export const referrals = sqliteTable(
  "referrals",
  {
    referred: text("referred").primaryKey(),
    referrer: text("referrer").notNull(),
    code: text("code").notNull(),
    campaign: text("campaign"),
    ipBucket: text("ip_bucket"),
    status: text("status", { enum: ["pending", "qualified", "rejected"] }).notNull(),
    reason: text("reason"),
    firstSeen: integer("first_seen").notNull(),
    qualifiedAt: integer("qualified_at"),
    qualifyingTicket: text("qualifying_ticket"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_referrals_referrer_status").on(t.referrer, t.status),
    index("idx_referrals_status_first_seen").on(t.status, t.firstSeen),
    index("idx_referrals_campaign_status").on(t.campaign, t.status),
  ],
);

export const referralIpBuckets = sqliteTable(
  "referral_ip_buckets",
  {
    wallet: text("wallet").notNull(),
    bucket: text("bucket").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.wallet, t.bucket] }),
    index("idx_referral_ip_buckets_bucket").on(t.bucket),
  ],
);

export const referralRewards = sqliteTable(
  "referral_rewards",
  {
    id: text("id").primaryKey(),
    referrer: text("referrer").notNull(),
    referred: text("referred").notNull(),
    createdAt: integer("created_at").notNull(),
    sentAt: integer("sent_at"),
  },
  (t) => [index("idx_referral_rewards_unsent").on(t.sentAt)],
);

export const referralFlags = sqliteTable("referral_flags", {
  referrer: text("referrer").primaryKey(),
  reason: text("reason").notNull(),
  details: text("details"),
  createdAt: integer("created_at").notNull(),
  reviewedAt: integer("reviewed_at"),
  reviewedBy: text("reviewed_by"),
  verdict: text("verdict"),
});

export const blinkReservations = sqliteTable(
  "blink_reservations",
  {
    round: text("round").notNull(),
    account: text("account").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.round, t.account] }),
    index("idx_blink_reservations_created_at").on(t.createdAt),
  ],
);
