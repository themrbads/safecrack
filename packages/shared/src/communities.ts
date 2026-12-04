/**
 * Communities (roadmap 5.3, 5.6, 5.7, Part 10). Owned by workstream: communities.
 *
 * Roles, member states, the fixed tag list, limits, the role matrix for running a community, and
 * the name and slug rules. Moderation powers (remove, warn, mute, ban) are not here: they come
 * from `permissionsFor(role)` in `safety.ts` (moderation), fed by `communityRole()` on the Worker.
 * Change additively only: new optional fields, new list members at the end.
 */
import { z } from "zod";
import type { ProfileCard } from "./handles";

export const COMMUNITY_ROLES = ["owner", "admin", "mod", "member"] as const;
export type CommunityRole = (typeof COMMUNITY_ROLES)[number];

/** active: in. pending: asked to join. invited: asked by an admin. banned: kept out. left: was in. */
export const MEMBER_STATUSES = ["active", "pending", "invited", "banned", "left"] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

export const VISIBILITIES = ["public", "private"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

/** open: anyone joins. request: admins accept. invite: only with an invite. */
export const JOIN_MODES = ["open", "request", "invite"] as const;
export type JoinMode = (typeof JOIN_MODES)[number];

/** starter: the ten seeded on day one. creator: run by a creator. player: everything else. */
export const COMMUNITY_KINDS = ["starter", "player", "creator"] as const;
export type CommunityKind = (typeof COMMUNITY_KINDS)[number];

export const NOTIFY_PREFS = ["all", "announcements", "none"] as const;
export type NotifyPref = (typeof NOTIFY_PREFS)[number];

/** The fixed tag list (a community picks up to 5). Label is what the app shows. */
export const COMMUNITY_TAGS = {
  sol: "SOL",
  btc: "BTC",
  beginners: "Beginners",
  "technical-analysis": "Technical analysis",
  competitive: "Competitive",
  tournaments: "Tournaments",
  defi: "DeFi",
  solana: "Solana",
  nigeria: "Nigeria",
  creators: "Creators",
  strategy: "Strategy",
  news: "News",
  education: "Learning",
  local: "Local",
  fun: "Just for fun",
} as const;
export type CommunityTag = keyof typeof COMMUNITY_TAGS;
export const COMMUNITY_TAG_IDS = Object.keys(COMMUNITY_TAGS) as CommunityTag[];

/** Image presets until uploads exist (discussions' media). Rendered by the app as crest art. */
export const COMMUNITY_IMAGE_PRESETS = Array.from({ length: 12 }, (_, i) => `crest-${i}`);

/** Free-tier sizing. Written up with the reasons in the communities ADR. */
export const COMMUNITY_LIMITS = {
  slugMin: 3,
  slugMax: 30,
  nameMax: 40,
  descriptionMax: 280,
  tagsMax: 5,
  rulesMax: 10,
  ruleMax: 200,
  /** Active members per community. */
  membersMax: 5_000,
  /** Communities one wallet is an active member of. */
  joinedMax: 20,
  /** Communities one wallet owns. */
  ownedMax: 3,
  /** New communities per wallet per day. */
  createsPerDay: 1,
  /** A creator must have been signed in for this long. */
  creatorMinAgeSecs: 24 * 3600,
  /** Open join requests per community. */
  pendingMax: 200,
  invitesPerAdminPerDay: 20,
} as const;

/** Things done inside a community that are not content moderation. */
export const COMMUNITY_ACTIONS = [
  "edit_settings",
  "edit_rules",
  "manage_requests",
  "invite",
  "create_event",
  "announce",
  "set_mod",
  "set_admin",
  "transfer_owner",
  "archive",
  "view_mod_log",
] as const;
export type CommunityAction = (typeof COMMUNITY_ACTIONS)[number];

const ROLE_ACTIONS: Record<CommunityRole, readonly CommunityAction[]> = {
  owner: COMMUNITY_ACTIONS,
  admin: [
    "edit_settings",
    "edit_rules",
    "manage_requests",
    "invite",
    "create_event",
    "announce",
    "set_mod",
    "view_mod_log",
  ],
  mod: ["manage_requests", "create_event", "view_mod_log"],
  member: [],
};

export function canDo(role: CommunityRole | null | undefined, action: CommunityAction): boolean {
  return role ? ROLE_ACTIONS[role].includes(action) : false;
}

/**
 * Can `actor` move `target` from `from` to `to`? The owner role only changes hands through a
 * transfer the new owner accepts, so neither side of a direct change may be "owner".
 * Owner: sets admin, mod, member. Admin: sets mod and member, on mods and members only.
 */
export function canSetRole(
  actor: CommunityRole | null | undefined,
  from: CommunityRole,
  to: CommunityRole,
): boolean {
  if (!actor || from === "owner" || to === "owner" || from === to) return false;
  if (actor === "owner") return true;
  if (actor === "admin") return from !== "admin" && to !== "admin";
  return false;
}

export const communityScopeKey = (id: string) => `community:${id}`;

// ---------- names and slugs ----------

/** Paths and words a community slug can't take. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "new",
  "create",
  "mine",
  "interests",
  "discover",
  "search",
  "settings",
  "admin",
  "api",
  "app",
  "play",
  "help",
  "about",
  "rules",
  "terms",
  "privacy",
  "support",
  "mod",
  "mods",
  "moderator",
  "moderators",
  "staff",
  "team",
  "system",
  "null",
  "undefined",
  "me",
  "all",
  "trending",
  "popular",
  "recommended",
  "official",
  "safecrack",
  "vault",
  "vaults",
]);

/** Words only admins may use in a name or slug (look-alikes included), to stop impersonation. */
export const PROTECTED_WORDS = [
  "safecrack",
  "official",
  "admin",
  "moderator",
  "staff",
  "support",
  "team",
] as const;

const LOOKALIKES: Record<string, string> = {
  "0": "o",
  "1": "l",
  "!": "l",
  "|": "l",
  i: "l",
  "3": "e",
  "4": "a",
  "@": "a",
  "5": "s",
  $: "s",
  "7": "t",
  "8": "b",
  "9": "g",
  // Cyrillic and Greek letters that look like Latin ones (NFKD doesn't fold them).
  а: "a",
  в: "b",
  е: "e",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  р: "p",
  с: "c",
  т: "t",
  у: "y",
  х: "x",
  і: "l",
  ј: "j",
  ѕ: "s",
  һ: "h",
  ԁ: "d",
  ԛ: "q",
  ԝ: "w",
  ӏ: "l",
  α: "a",
  ε: "e",
  ι: "l",
  κ: "k",
  ν: "v",
  ο: "o",
  ρ: "p",
  τ: "t",
  υ: "u",
  χ: "x",
};

/** Folds a string to its look-alike skeleton: lowercase, no accents, no separators, 0 -> o, rn -> m. */
export function skeleton(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[\s_.\-'"`]/g, "")
    .replace(/vv/g, "w")
    .replace(/rn/g, "m")
    .replace(/./g, (ch) => LOOKALIKES[ch] ?? ch);
}

const PROTECTED_SKELETONS = PROTECTED_WORDS.map(skeleton);

export const containsProtectedWord = (s: string): boolean => {
  const sk = skeleton(s);
  return PROTECTED_SKELETONS.some((w) => sk.includes(w));
};

export type SlugProblem = "length" | "chars" | "reserved" | "protected";
export const SLUG_PROBLEMS: Record<SlugProblem, string> = {
  length: `Use ${COMMUNITY_LIMITS.slugMin} to ${COMMUNITY_LIMITS.slugMax} characters.`,
  chars: "Use lowercase letters, numbers and single dashes, not at the start or end.",
  reserved: "That address is reserved.",
  protected: "That address looks official. Pick another.",
};

export const normalizeSlug = (raw: string) => raw.trim().toLowerCase();

export function slugProblem(slug: string, opts: { admin?: boolean } = {}): SlugProblem | null {
  if (slug.length < COMMUNITY_LIMITS.slugMin || slug.length > COMMUNITY_LIMITS.slugMax) {
    return "length";
  }
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return "chars";
  if (opts.admin) return null;
  if (RESERVED_SLUGS.has(slug)) return "reserved";
  if (containsProtectedWord(slug)) return "protected";
  return null;
}

export type NameProblem = "length" | "chars" | "protected";
export const NAME_PROBLEMS: Record<NameProblem, string> = {
  length: `Use 3 to ${COMMUNITY_LIMITS.nameMax} characters.`,
  chars: "Use letters, numbers, spaces and simple punctuation.",
  protected: "That name looks official. Pick another.",
};

/** Plain text: letters (any script), numbers, spaces and a little punctuation. */
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} '&.,!?()-]*$/u;

export function nameProblem(name: string, opts: { admin?: boolean } = {}): NameProblem | null {
  const n = name.trim();
  if (n.length < 3 || n.length > COMMUNITY_LIMITS.nameMax) return "length";
  if (!NAME_RE.test(n)) return "chars";
  if (!opts.admin && containsProtectedWord(n)) return "protected";
  return null;
}

// ---------- request bodies ----------

/** Single-line plain text, no angle brackets or control characters. Rendered escaped anyway. */
const plain = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
    .regex(/^[^<>\u0000-\u001f\u007f]*$/, "plain text only");

export const zCommunityTags = z.array(z.enum(COMMUNITY_TAG_IDS)).max(COMMUNITY_LIMITS.tagsMax);
export const zCommunityRules = z
  .array(plain(COMMUNITY_LIMITS.ruleMax).pipe(z.string().min(1)))
  .max(COMMUNITY_LIMITS.rulesMax);

export const zCreateCommunity = z.object({
  slug: z.string().transform(normalizeSlug),
  name: z.string().trim(),
  description: plain(COMMUNITY_LIMITS.descriptionMax).default(""),
  image: z.enum(COMMUNITY_IMAGE_PRESETS as [string, ...string[]]).optional(),
  visibility: z.enum(VISIBILITIES).default("public"),
  joinMode: z.enum(JOIN_MODES).default("open"),
  tags: zCommunityTags.default([]),
  rules: zCommunityRules.default([]),
  turnstileToken: z.string().max(2048).optional(),
});
export type CreateCommunity = z.infer<typeof zCreateCommunity>;

export const zUpdateCommunity = z.object({
  name: z.string().trim().optional(),
  description: plain(COMMUNITY_LIMITS.descriptionMax).optional(),
  image: z.enum(COMMUNITY_IMAGE_PRESETS as [string, ...string[]]).optional(),
  visibility: z.enum(VISIBILITIES).optional(),
  joinMode: z.enum(JOIN_MODES).optional(),
  tags: zCommunityTags.optional(),
});
export type UpdateCommunity = z.infer<typeof zUpdateCommunity>;

export const zRulesBody = z.object({ rules: zCommunityRules });
export const zAcceptRules = z.object({ version: z.number().int().positive() });
export const zJoinBody = z.object({
  invite: z
    .string()
    .regex(/^[a-z2-7]{10}$/)
    .optional(),
  /** The rules version the player just read; required when the community has rules. */
  rulesVersion: z.number().int().positive().optional(),
});
export const zMyMembership = z.object({ notifyPref: z.enum(NOTIFY_PREFS) });

/**
 * A member in a team action: a wallet, or the opaque `ref` the members and requests lists give
 * for every row (members who hid their wallet only ever appear by ref).
 */
export const zMemberId = z.string().min(32).max(120);
export const zRequestsBody = z.object({
  wallets: z.array(zMemberId).min(1).max(50),
  action: z.enum(["accept", "reject"]),
});
export const zRoleBody = z.object({
  wallet: zMemberId,
  role: z.enum(["admin", "mod", "member"]),
});
export const zWalletBody = z.object({ wallet: zMemberId });

// ---------- invites ----------

export const INVITE_DEFAULTS = { maxUses: 10, expiresHours: 72 } as const;
export const zCreateInvite = z.object({
  maxUses: z.number().int().min(1).max(100).default(INVITE_DEFAULTS.maxUses),
  expiresHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 30)
    .default(INVITE_DEFAULTS.expiresHours),
});
/** Direct invite: a handle (profiles) or a wallet. */
export const zDirectInvite = z
  .object({
    handle: z.string().min(1).max(30).optional(),
    wallet: z.string().min(32).max(44).optional(),
  })
  .refine((v) => Boolean(v.handle) !== Boolean(v.wallet), "give a handle or a wallet");

// ---------- events (F5.3.22, F5.6) ----------

export const EVENT_KINDS = [
  "discussion",
  "special_prediction",
  "tournament",
  "competition",
  "campaign",
  "vault_announcement",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const EVENT_KIND_LABELS: Record<EventKind, string> = {
  discussion: "Live discussion",
  special_prediction: "Special prediction",
  tournament: "Tournament",
  competition: "Competition",
  campaign: "Campaign",
  vault_announcement: "Vault announcement",
};

export const EVENT_LIMITS = {
  titleMax: 80,
  descriptionMax: 500,
  /** Longest event window. */
  maxDurationSecs: 14 * 86_400,
  /** How far ahead an event can be scheduled. */
  maxLeadSecs: 90 * 86_400,
  /** Reminder before the start. */
  reminderSecs: 15 * 60,
  /** Live discussion rooms open this long before the start. */
  roomEarlySecs: 10 * 60,
} as const;

const httpsUrl = z
  .string()
  .max(200)
  .url()
  .refine((u) => u.startsWith("https://"), "https links only");

export const zCreateEvent = z
  .object({
    kind: z.enum(EVENT_KINDS),
    title: plain(EVENT_LIMITS.titleMax).pipe(z.string().min(3)),
    description: plain(EVENT_LIMITS.descriptionMax).default(""),
    startsAt: z.number().int().positive(),
    endsAt: z.number().int().positive(),
    host: z.string().min(32).max(44).optional(),
    sponsorLabel: plain(40).optional(),
    sponsorUrl: httpsUrl.optional(),
    vaultRef: z
      .string()
      .regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
      .optional(),
    pinned: z.boolean().default(false),
  })
  .refine((e) => e.endsAt > e.startsAt, "the end must be after the start")
  .refine(
    (e) => e.endsAt - e.startsAt <= EVENT_LIMITS.maxDurationSecs,
    "events last 14 days at most",
  )
  .refine((e) => e.kind !== "vault_announcement" || Boolean(e.vaultRef), "link the vault");
export type CreateEvent = z.infer<typeof zCreateEvent>;

// ---------- announcements ----------

export const ANNOUNCEMENT_MAX = 500;
export const zAnnounce = z.object({ text: plain(ANNOUNCEMENT_MAX).pipe(z.string().min(1)) });

// ---------- discovery (F5.7) ----------

export const DISCOVER_MODES = [
  "trending",
  "popular",
  "recommended",
  "interests",
  "followed",
  "search",
  "creators",
] as const;
export type DiscoverMode = (typeof DISCOVER_MODES)[number];
export const SEARCH_MAX = 30;
export const zDiscoverQuery = z.object({
  mode: z.enum(DISCOVER_MODES).default("trending"),
  q: z.string().trim().max(SEARCH_MAX).optional(),
  tag: z.enum(COMMUNITY_TAG_IDS).optional(),
});
export const zInterests = z.object({ tags: zCommunityTags });

/**
 * Trending score (docs/research/community-discovery-ranking.md): joins count double, posts once,
 * over a gentle age gravity so new communities can rise without burying established busy ones.
 * Needs at least 3 joins and 3 posts in 7 days to show at all.
 */
export function trendingScore(joins7d: number, posts7d: number, ageDays: number): number {
  if (joins7d < 3 || posts7d < 3) return 0;
  const age = Math.min(Math.max(ageDays, 0), 30);
  return (2 * joins7d + posts7d) / (age + 2) ** 0.8;
}

// ---------- API shapes ----------

/** A community as lists and the page show it. Private ones are only sent to members. */
export interface CommunitySummary {
  id: string;
  slug: string;
  name: string;
  description: string;
  image: string | null;
  visibility: Visibility;
  joinMode: JoinMode;
  tags: CommunityTag[];
  kind: CommunityKind;
  verifiedCreator: boolean;
  memberCount: number;
}

export interface CommunityStats {
  members: number;
  joined7d: number;
  active7d: number;
  posts7d: number;
  eventsUpcoming: number;
  attended7d: number;
  topContributors: { card: ProfileCard; score: number }[];
  boardRebuiltAt: number | null;
  computedAt: number;
}

export interface MyMembership {
  status: MemberStatus;
  role: CommunityRole | null;
  notifyPref: NotifyPref;
  rulesAccepted: number;
}

export interface CommunityPage extends CommunitySummary {
  rules: string[];
  rulesVersion: number;
  /** Null for the starter communities (run by the Safecrack team). */
  owner: ProfileCard | null;
  archived: boolean;
  me: MyMembership | null;
  /** What the viewer may do here (from their role). */
  can: CommunityAction[];
  stats: CommunityStats | null;
  chatRoomId: string;
  /** Linked asset chat room for the SOL and BTC starters. */
  assetRoomId: string | null;
  /** An open ownership offer, shown to the owner and to the player it was offered to. */
  pendingTransfer: { to: ProfileCard; expiresAt: number } | null;
}

export interface CommunityEvent {
  id: number;
  communityId: string;
  kind: EventKind;
  title: string;
  description: string;
  startsAt: number;
  endsAt: number;
  host: ProfileCard;
  sponsorLabel: string | null;
  sponsorUrl: string | null;
  vaultRef: string | null;
  tournamentId: string | null;
  pinned: boolean;
  roomId: string | null;
  rsvpCount: number;
  status: "scheduled" | "cancelled";
  rsvped?: boolean;
}

export const actionsFor = (role: CommunityRole | null): CommunityAction[] =>
  COMMUNITY_ACTIONS.filter((a) => canDo(role, a));
