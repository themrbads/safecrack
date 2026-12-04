// Owned by workstream: social-graph. Follows, privacy and the activity feed, shared by the
// Worker and the app. ADR 0017 (feed model and privacy defaults).
import { z } from "zod";

/** Who may start a DM with this wallet. `requests` (the default) sends a one-message request. */
export const DM_POLICIES = ["everyone", "requests", "followers", "nobody"] as const;
export type DmPolicy = (typeof DM_POLICIES)[number];

/**
 * A wallet's privacy settings. Defaults protect without hiding anything: tickets are public on
 * chain anyway, so lists and activity are visible unless the owner turns them off.
 */
export interface Privacy {
  dm: DmPolicy;
  /** Private account: a new follow waits as `pending` until the owner accepts it. */
  approveFollowers: boolean;
  showFollowers: boolean;
  showFollowing: boolean;
  showActivity: boolean;
  appearInSuggestions: boolean;
}

export const DEFAULT_PRIVACY: Privacy = {
  dm: "requests",
  approveFollowers: false,
  showFollowers: true,
  showFollowing: true,
  showActivity: true,
  appearInSuggestions: true,
};

/** PUT /api/v1/me/privacy: any subset of the fields. */
export const privacyUpdateSchema = z
  .object({
    dm: z.enum(DM_POLICIES),
    approveFollowers: z.boolean(),
    showFollowers: z.boolean(),
    showFollowing: z.boolean(),
    showActivity: z.boolean(),
    appearInSuggestions: z.boolean(),
  })
  .partial()
  .strict();
export type PrivacyUpdate = z.infer<typeof privacyUpdateSchema>;

/**
 * Feed-worthy kinds, the only ones stored in `activities`. Ordinary tickets are not activities
 * (the indexer already has them). `tournament_result` arrives with Wave 4.
 */
export const ACTIVITY_KINDS = [
  "perfect_ticket",
  "big_win",
  "level_up",
  "achievement",
  "streak_milestone",
  "post",
  "joined_community",
  "tournament_result",
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/** Payload JSON is capped so a feed page stays small. */
export const ACTIVITY_PAYLOAD_MAX_BYTES = 400;

export const activityRefSchema = z.object({
  type: z.string().min(1).max(32),
  id: z.string().min(1).max(128),
});
export type ActivityRef = z.infer<typeof activityRefSchema>;

export const activityInputSchema = z.object({
  actor: z.string().min(32).max(44),
  kind: z.enum(ACTIVITY_KINDS),
  ref: activityRefSchema.optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  /** Deterministic: `<event id>:<kind>` for chain events, `<source>:<id>` otherwise. */
  dedupeKey: z.string().min(1).max(200),
  /** When it happened (unix seconds). Defaults to now. */
  occurredAt: z.number().int().positive().optional(),
});
export type ActivityInput = z.infer<typeof activityInputSchema>;

export type FollowStatus = "active" | "pending";
/** What the viewer sees on a follow button. */
export type FollowState = "none" | "requested" | "following";

export const MUTE_SCOPES = ["feed", "all"] as const;
export type MuteScope = (typeof MUTE_SCOPES)[number];

/** Limits, shared so the app can explain a refusal. */
export const FOLLOW_CAP = 1_000;
export const FOLLOWS_PER_HOUR = 60;
export const NEW_ACCOUNT_FOLLOWS_PER_DAY = 10;
export const FEED_WINDOW_SECS = 72 * 3600;
export const LIST_PAGE = 30;
