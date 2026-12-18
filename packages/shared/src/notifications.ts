import { z } from "zod";

/**
 * Notifications contract (Wave 3, owned by workstream `notifications`).
 *
 * Every feature tells a player something through ONE server call:
 *
 *   notify(env, { kind, to, actor?, ref?, dedupeKey, groupKey?, data? })   // src/notifications/notify.ts
 *
 * It never throws, is safe to call twice with the same `dedupeKey`, drops self-notifications,
 * checks blocks, preferences, quiet hours and a daily cap, writes the inbox row and hands the
 * row to the channels (in-app, push, later email). Call it inside `ctx.waitUntil`.
 *
 * Conventions for `data` (all optional, 1 KB max): `url` an app path under /play that overrides
 * the kind's deep link; `title`, `snippet`, `text`, `name` short display text; `community` the
 * community slug for links; `communityId` lets a player's community mute drop it; `preview` DM
 * text (shown only with "show previews" on). Never put a wallet in display text: pass `actor`.
 *
 * This file holds what the Worker and the app share: the kind list, each kind's defaults and
 * text, the preference shape and the API shapes. Adding a kind is additive (append to the list
 * and to `KIND_SPECS`); renaming or removing one needs an ADR.
 */

export const NOTIFY_KINDS = [
  // Community and discussions (F5.9.01 to 03, F10.3.07)
  "community_post",
  "comment",
  "reply",
  "reaction_summary",
  "mention",
  // Chat (F5.9.04, F10.3.08)
  "dm",
  "dm_request",
  "group_invite",
  // Communities (F5.9.05, 06)
  "community_announcement",
  "community_invite",
  // Competition (Wave 4 calls these; F5.9.07, 10, F10.3.04, 09)
  "tournament_invite",
  "tournament_announcement",
  "challenge_invite",
  "team_invite",
  // Social graph (F5.9.08, 09, F10.3.05, 06)
  "friend_activity",
  "followed_activity",
  "new_follower",
  "follow_request",
  // Game (F10.3.03)
  "new_vault",
  "result_ready",
  // Partners (F8.6.12): an approved announcement, sent only to people who follow the partner
  "partner_announcement",
  // Safety
  "moderation_notice",
  "appeal_result",
  // Summaries and the rest (F10.3.10)
  "weekly_summary",
  "system",
] as const;
export type NotifyKind = (typeof NOTIFY_KINDS)[number];

export const NOTIFY_CHANNELS = ["inapp", "push", "email"] as const;
export type NotifyChannelId = (typeof NOTIFY_CHANNELS)[number];

/** Groups shown as sections on the preferences screen. */
export type KindSection = "social" | "community" | "chat" | "competition" | "game" | "account";

/** What a template gets: the row as stored, plus display names resolved at read time. */
export interface RenderInput {
  /** Display name of the latest actor ("someone" when unknown or hidden). */
  actor: string;
  /** How many events this row collapsed (grouping); 1 for a plain row. */
  count: number;
  data: Record<string, unknown>;
  ref?: { type: string; id: string } | null;
  /** DMs: show the message text only when the player turned previews on. */
  showPreviews?: boolean;
}

export interface KindSpec {
  section: KindSection;
  /** Default per channel when the player never touched the switch. Email is stored but unsent. */
  defaults: Record<NotifyChannelId, boolean>;
  /** Pushed first and never held for the daily digest (dm, moderation_notice). */
  urgent?: boolean;
  /** In "digest" mode these kinds don't push one by one; they go in one push a day. */
  digest?: boolean;
  /**
   * Default grouping when the caller passes no `groupKey`: "ref" collapses every unread row of
   * this kind about the same `ref` into one ("12 people reacted"). Absent: one row per event.
   */
  groupBy?: "ref";
  /** The player can turn the in-app row off too (false: only push/email are switchable). */
  inappOptional?: boolean;
  title(v: RenderInput): string;
  body(v: RenderInput): string;
  /** App path under /play, e.g. "/vault/123". `data.url` (an app path) overrides it. */
  link(v: RenderInput): string;
}

const s = (v: unknown, fallback = ""): string =>
  typeof v === "string" && v.length ? v.slice(0, 120) : fallback;
const others = (v: RenderInput) =>
  v.count > 1 ? `${v.actor} and ${v.count - 1} other${v.count > 2 ? "s" : ""}` : v.actor;
const refLink = (v: RenderInput, base: string) => (v.ref ? `${base}/${v.ref.id}` : "/");
const on = { inapp: true, push: true, email: false };
const quiet = { inapp: true, push: false, email: false };
const off = { inapp: false, push: false, email: false };

export const KIND_SPECS: Record<NotifyKind, KindSpec> = {
  community_post: {
    section: "community",
    defaults: quiet,
    digest: true,
    groupBy: "ref",
    inappOptional: true,
    title: (v) =>
      v.count > 1 ? `${v.count} new posts in ${s(v.data.community, "a community")}` : "New post",
    body: (v) => `${v.actor} posted ${s(v.data.title) ? `"${s(v.data.title)}"` : "something new"}`,
    link: (v) => (s(v.data.community) ? `/c/${s(v.data.community)}` : "/"),
  },
  comment: {
    section: "community",
    defaults: on,
    digest: true,
    groupBy: "ref",
    title: (v) => `${others(v)} commented`,
    body: (v) => `On ${s(v.data.title) ? `"${s(v.data.title)}"` : "your post"}`,
    link: (v) => s(v.data.url, refLink(v, "/p")),
  },
  reply: {
    section: "community",
    defaults: on,
    digest: true,
    groupBy: "ref",
    title: (v) => `${others(v)} replied to you`,
    body: (v) => s(v.data.snippet, "Tap to read the reply"),
    link: (v) => s(v.data.url, refLink(v, "/p")),
  },
  reaction_summary: {
    section: "community",
    defaults: quiet,
    digest: true,
    groupBy: "ref",
    inappOptional: true,
    title: (v) => (v.count > 1 ? `${v.count} people reacted` : `${v.actor} reacted`),
    body: (v) => `To ${s(v.data.title) ? `"${s(v.data.title)}"` : "your post"}`,
    link: (v) => s(v.data.url, refLink(v, "/p")),
  },
  mention: {
    section: "community",
    defaults: on,
    title: (v) => `${v.actor} mentioned you`,
    body: (v) => s(v.data.snippet, "Tap to see where"),
    link: (v) => s(v.data.url, "/"),
  },
  dm: {
    section: "chat",
    defaults: on,
    urgent: true,
    groupBy: "ref",
    title: (v) =>
      v.count > 1 ? `${v.count} new messages from ${v.actor}` : `Message from ${v.actor}`,
    body: (v) => (v.showPreviews ? s(v.data.preview, "New message") : "Tap to read"),
    link: (v) => s(v.data.url, refLink(v, "/chat")),
  },
  dm_request: {
    section: "chat",
    defaults: on,
    title: (v) => `${v.actor} wants to message you`,
    body: () => "Accept or ignore the request",
    link: (v) => s(v.data.url, "/chat/requests"),
  },
  group_invite: {
    section: "chat",
    defaults: on,
    title: (v) => `${v.actor} invited you to a group`,
    body: (v) => s(v.data.name, "Tap to see the invite"),
    link: (v) => s(v.data.url, refLink(v, "/chat")),
  },
  community_announcement: {
    section: "community",
    defaults: on,
    title: (v) => `Announcement in ${s(v.data.community, "your community")}`,
    body: (v) => s(v.data.title, "Tap to read it"),
    link: (v) => (s(v.data.community) ? `/c/${s(v.data.community)}` : "/"),
  },
  community_invite: {
    section: "community",
    defaults: on,
    title: (v) => `${v.actor} invited you to ${s(v.data.community, "a community")}`,
    body: () => "Tap to join or decline",
    link: (v) => (s(v.data.community) ? `/c/${s(v.data.community)}` : "/"),
  },
  tournament_invite: {
    section: "competition",
    defaults: on,
    title: (v) => `${v.actor} invited you to a tournament`,
    body: (v) => s(v.data.name, "Tap to see the details"),
    link: (v) => refLink(v, "/t"),
  },
  tournament_announcement: {
    section: "competition",
    defaults: on,
    digest: true,
    title: (v) => s(v.data.name, "Tournament update"),
    body: (v) => s(v.data.text, "There is news from a tournament you follow"),
    link: (v) => refLink(v, "/t"),
  },
  challenge_invite: {
    section: "competition",
    defaults: on,
    title: (v) => `${v.actor} challenged you`,
    body: (v) => s(v.data.text, "Head to head on the next vault"),
    link: (v) => s(v.data.url, "/"),
  },
  team_invite: {
    section: "competition",
    defaults: on,
    title: (v) => `${v.actor} invited you to ${s(v.data.team, "a team")}`,
    body: () => "Tap to join or decline",
    link: (v) => s(v.data.url, s(v.data.slug) ? `/team/${s(v.data.slug)}` : "/teams"),
  },
  friend_activity: {
    section: "social",
    defaults: quiet,
    digest: true,
    groupBy: "ref",
    inappOptional: true,
    title: (v) => s(v.data.title, `${v.actor} did something new`),
    body: (v) => s(v.data.text, "Tap to see it"),
    link: (v) => s(v.data.url, "/"),
  },
  followed_activity: {
    section: "social",
    defaults: on,
    digest: true,
    groupBy: "ref",
    title: (v) => s(v.data.title, `${v.actor} has news`),
    body: (v) => s(v.data.text, "Tap to see it"),
    link: (v) => s(v.data.url, "/"),
  },
  new_follower: {
    section: "social",
    defaults: quiet,
    digest: true,
    groupBy: "ref",
    inappOptional: true,
    title: (v) => `${others(v)} followed you`,
    body: () => "Tap to see who",
    link: () => "/you",
  },
  follow_request: {
    section: "social",
    defaults: on,
    title: (v) => `${v.actor} asked to follow you`,
    body: () => "Approve or decline",
    link: () => "/you",
  },
  new_vault: {
    section: "game",
    defaults: off,
    inappOptional: true,
    title: () => "A new vault is open",
    body: (v) => s(v.data.text, "Five new calls. Get your ticket in before it locks."),
    link: () => "/",
  },
  result_ready: {
    section: "game",
    defaults: on,
    inappOptional: true,
    title: (v) => s(v.data.title, "Your vault settled"),
    body: (v) => s(v.data.text, "See how your ticket did"),
    link: (v) => (s(v.data.roundId) ? `/vault/${s(v.data.roundId)}` : "/you"),
  },
  partner_announcement: {
    section: "game",
    defaults: on,
    inappOptional: true,
    title: (v) => s(v.data.name, "A partner"),
    body: (v) => s(v.data.title, "Tap to read their announcement"),
    link: (v) => (s(v.data.partner) ? `/p/${s(v.data.partner)}` : "/"),
  },
  moderation_notice: {
    section: "account",
    defaults: on,
    urgent: true,
    title: (v) => s(v.data.title, "A note from the moderators"),
    body: (v) => s(v.data.text, "Tap to read it"),
    link: (v) => s(v.data.url, "/notifications"),
  },
  appeal_result: {
    section: "account",
    defaults: on,
    title: () => "Your appeal has an answer",
    body: (v) => s(v.data.text, "Tap to read it"),
    link: (v) => s(v.data.url, "/notifications"),
  },
  weekly_summary: {
    section: "game",
    defaults: on,
    title: () => "Your week in the vault",
    body: (v) => s(v.data.text, "Your weekly numbers are in"),
    link: () => "/you",
  },
  system: {
    section: "account",
    defaults: quiet,
    title: (v) => s(v.data.title, "Safecrack"),
    body: (v) => s(v.data.text),
    link: (v) => s(v.data.url, "/"),
  },
};

/** An in-app path only: "//host" and "/\\host" are read by browsers as another site. */
export function safeAppPath(url: string): string {
  return url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\") ? url : "/";
}

/** Text for one inbox row or push. Never contains a wallet: `actor` is a resolved display name. */
export function renderNotification(
  kind: NotifyKind,
  v: RenderInput,
): { title: string; body: string; url: string } {
  const spec = KIND_SPECS[kind];
  const url = spec.link(v);
  return {
    title: spec.title(v).slice(0, 120),
    body: spec.body(v).slice(0, 240),
    url: safeAppPath(url),
  };
}

/** The grouping key `notify()` uses: the caller's, else the kind's rule, else the dedupe key. */
export function groupKeyFor(input: {
  kind: NotifyKind;
  ref?: { type: string; id: string };
  dedupeKey: string;
  groupKey?: string;
}): string {
  if (input.groupKey) return `${input.kind}:${input.groupKey}`;
  if (KIND_SPECS[input.kind].groupBy === "ref" && input.ref)
    return `${input.kind}:${input.ref.type}:${input.ref.id}`;
  return `${input.kind}#${input.dedupeKey}`;
}

const wallet = z.string().min(32).max(44);
const key = z.string().min(1).max(200);

/** Server-side input of `notify()`. `data` stays small: it is stored on every row. */
export const notifyInputSchema = z.object({
  kind: z.enum(NOTIFY_KINDS),
  to: wallet,
  actor: wallet.optional(),
  ref: z.object({ type: z.string().min(1).max(40), id: z.string().min(1).max(120) }).optional(),
  dedupeKey: key,
  groupKey: key.optional(),
  data: z
    .record(z.string(), z.unknown())
    .optional()
    .refine((d) => d === undefined || JSON.stringify(d).length <= 1024, "data over 1 KB"),
});
export type NotifyInput = z.input<typeof notifyInputSchema>;

/** Per-recipient daily caps. Over the cap a notification only bumps a `suppressed` counter. */
export const DAILY_CAP = { inapp: 100, push: 20 } as const;
/** Most notifications one actor can cause for one recipient in a day (stops spam by one account). */
export const ACTOR_DAILY_CAP = 10;
/** Direct messages are wanted traffic, so one sender gets a higher limit to one recipient. */
export const DM_ACTOR_DAILY_CAP = 60;
export const actorDailyCap = (kind: NotifyKind): number =>
  kind === "dm" ? DM_ACTOR_DAILY_CAP : ACTOR_DAILY_CAP;
/**
 * Kinds the daily caps never hold back: account and moderation notices (a sanction or an appeal
 * answer must arrive however busy the inbox is) and direct messages, which are urgent. Spam is
 * limited per actor (`actorDailyCap`) instead.
 */
export const capExempt = (kind: NotifyKind): boolean =>
  KIND_SPECS[kind].section === "account" || kind === "dm";

/** "New vault" alerts are opt-in: 96 vaults a day is too many pushes. */
export const NEW_VAULT_MODES = ["off", "first_of_day", "hourly_digest"] as const;
export type NewVaultMode = (typeof NEW_VAULT_MODES)[number];

/** Player-wide settings (one row per wallet; absent means these defaults). */
export const notificationSettingsSchema = z.object({
  /** Minutes after local midnight; both null means no quiet hours. */
  quietStart: z.number().int().min(0).max(1439).nullable(),
  quietEnd: z.number().int().min(0).max(1439).nullable(),
  /** The player's UTC offset in minutes (an offset, not a place), e.g. 60 for Lagos. */
  tzOffset: z.number().int().min(-720).max(840),
  /** Batch the `digest` kinds into one push a day. */
  digest: z.boolean(),
  /** Unix seconds; until then nothing pushes ("pause all for 24 h"). */
  pausedUntil: z.number().int().nullable(),
  /** Show DM text in pushes and the inbox. Off by default. */
  showPreviews: z.boolean(),
  newVault: z.enum(NEW_VAULT_MODES),
});
export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;

export const DEFAULT_SETTINGS: NotificationSettings = {
  quietStart: null,
  quietEnd: null,
  tzOffset: 0,
  digest: false,
  pausedUntil: null,
  showPreviews: false,
  newVault: "off",
};

/** One switch: a kind on a channel. Only overrides of the defaults are stored. */
export const prefSchema = z.object({
  kind: z.enum(NOTIFY_KINDS),
  channel: z.enum(NOTIFY_CHANNELS),
  enabled: z.boolean(),
});
export type NotificationPref = z.infer<typeof prefSchema>;

/** Effective switch: the player's override, else the kind's default. */
export function prefEnabled(
  overrides: readonly NotificationPref[],
  kind: NotifyKind,
  channel: NotifyChannelId,
): boolean {
  const o = overrides.find((p) => p.kind === kind && p.channel === channel);
  if (channel === "inapp" && !KIND_SPECS[kind].inappOptional) return true;
  return o ? o.enabled : KIND_SPECS[kind].defaults[channel];
}

/** True when `nowSecs` falls inside the player's quiet hours (window may wrap midnight). */
export function inQuietHours(settings: NotificationSettings, nowSecs: number): boolean {
  const { quietStart: a, quietEnd: b, tzOffset } = settings;
  if (a === null || b === null || a === b) return false;
  const local = (((Math.floor(nowSecs / 60) + tzOffset) % 1440) + 1440) % 1440;
  return a < b ? local >= a && local < b : local >= a || local < b;
}

/** One inbox row as the API returns it. */
export interface InboxItem {
  id: number;
  kind: NotifyKind;
  title: string;
  body: string;
  url: string;
  count: number;
  actor: string | null;
  createdAt: number;
  updatedAt: number;
  read: boolean;
}
