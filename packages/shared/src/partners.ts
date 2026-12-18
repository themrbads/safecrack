/**
 * Partners (roadmap 8.6, 9.6, Part 16). Owned by workstream: partners. ADRs 0030 to 0032.
 *
 * Kinds, statuses, limits, the slug and brand rules, the contrast check, the logo sniffer, the
 * small-count rule for analytics and every request schema. Shared by the Worker and the app.
 * Change additively only: new optional fields, new list members at the end.
 */
import { z } from "zod";
import { PROTECTED_WORDS, RESERVED_SLUGS, skeleton } from "./communities";

export const PARTNER_KINDS = [
  "defi",
  "nft",
  "infra",
  "wallet",
  "token",
  "dev_community",
  "ecosystem_org",
] as const;
export type PartnerKind = (typeof PARTNER_KINDS)[number];
export const PARTNER_KIND_LABELS: Record<PartnerKind, string> = {
  defi: "DeFi protocol",
  nft: "NFT community",
  infra: "Infrastructure provider",
  wallet: "Wallet",
  token: "Token ecosystem",
  dev_community: "Developer community",
  ecosystem_org: "Ecosystem organization",
};

/** pending: applied, nothing public. approved: live. suspended: taken down, keys stop working. */
export const PARTNER_STATUSES = ["pending", "approved", "suspended"] as const;
export type PartnerStatus = (typeof PARTNER_STATUSES)[number];

export const PARTNER_ROLES = ["owner", "editor"] as const;
export type PartnerRole = (typeof PARTNER_ROLES)[number];

/** requested: asked. active: admin made the vault. ended: over. rejected: admin said no. cancelled: partner withdrew. */
export const CAMPAIGN_STATUSES = ["requested", "active", "ended", "rejected", "cancelled"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];
/** A campaign that still counts toward the "3 open" cap. */
export const OPEN_CAMPAIGN_STATUSES: readonly CampaignStatus[] = ["requested", "active"];

export const ANNOUNCEMENT_STATUSES = ["pending", "approved", "rejected"] as const;
export type AnnouncementStatus = (typeof ANNOUNCEMENT_STATUSES)[number];

/** Key scopes an admin can grant a partner's API keys (checked by public-api's middleware). */
export const PARTNER_SCOPES = [
  "partner:campaign:read",
  "partner:analytics:read",
  "partner:branding:read",
] as const;
export type PartnerScope = (typeof PARTNER_SCOPES)[number];
export const PARTNER_SCOPE_LABELS: Record<PartnerScope, string> = {
  "partner:campaign:read": "Read your campaigns and funding proof",
  "partner:analytics:read": "Read campaign counts (never players)",
  "partner:branding:read": "Read your public brand",
};

export const PARTNER_LIMITS = {
  nameMin: 2,
  nameMax: 40,
  slugMin: 3,
  slugMax: 32,
  taglineMax: 80,
  descriptionMax: 600,
  linksMax: 5,
  linkMax: 200,
  logoMaxBytes: 32 * 1024,
  /** One logo upload an hour per partner. */
  logoEverySecs: 3600,
  /** Admin approvals per UTC day. */
  approvalsPerDay: 20,
  /** Campaigns that are `requested` or `active` at once, per partner. */
  openCampaigns: 3,
  announcementMax: 280,
  announcementTitleMax: 60,
  /** One announcement a day per partner. */
  announcementEverySecs: 86_400,
  /** Pending applications one wallet may have. */
  pendingPerWallet: 1,
  /** Applications per IP per day. */
  appliesPerIpPerDay: 5,
  /** Campaign length bounds, in days. */
  campaignDaysMin: 1,
  campaignDaysMax: 30,
  /** Campaign must start within this many days. */
  startWithinDays: 60,
  /** Followers notified in one cron pass. */
  notifyPerPass: 25,
} as const;

/** Analytics cells with fewer players than this are hidden (ADR 0032). */
export const MIN_PLAYERS_SHOWN = 5;

/** The campaign's day counters, as the dashboard receives them. `null` means "fewer than 5 players". */
export interface DayCounts {
  day: string;
  views: number;
  embedViews: number;
  linkClicks: number;
  signups: number | null;
  tickets: number | null;
  players: number | null;
  /** Atomic play-USDC units added by indexed `PotFunded` events from the partner's wallets. */
  potAdded: string;
}

/** Applies the small-count rule to one row. Views and clicks carry no player identity, so stay. */
export function maskDay(row: {
  day: string;
  views: number;
  embedViews: number;
  linkClicks: number;
  signups: number;
  tickets: number;
  players: number;
  potAdded: string | number;
}): DayCounts {
  const hide = row.players < MIN_PLAYERS_SHOWN;
  return {
    day: row.day,
    views: row.views,
    embedViews: row.embedViews,
    linkClicks: row.linkClicks,
    signups: row.signups < MIN_PLAYERS_SHOWN ? null : row.signups,
    tickets: hide ? null : row.tickets,
    players: hide ? null : row.players,
    potAdded: String(row.potAdded),
  };
}

// ---------- slugs ----------

export type PartnerSlugProblem = "length" | "chars" | "reserved" | "protected";
export const PARTNER_SLUG_PROBLEMS: Record<PartnerSlugProblem, string> = {
  length: `Use ${PARTNER_LIMITS.slugMin} to ${PARTNER_LIMITS.slugMax} characters.`,
  chars: "Use lowercase letters, numbers and single dashes, not at the start or end.",
  reserved: "That address is reserved.",
  protected: "That address looks like Safecrack staff or an official page. Pick another.",
};
/** Extra words a partner can't take: the app's own paths under /p and /partners. */
const PARTNER_RESERVED = new Set(["go", "logo", "apply", "mine", "c", "partners", "partner"]);
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PROTECTED_KEYS = PROTECTED_WORDS.map(skeleton);

export const normalizePartnerSlug = (raw: string) => raw.trim().toLowerCase();

export function partnerSlugProblem(slug: string): PartnerSlugProblem | null {
  if (slug.length < PARTNER_LIMITS.slugMin || slug.length > PARTNER_LIMITS.slugMax) return "length";
  if (!SLUG_RE.test(slug)) return "chars";
  if (RESERVED_SLUGS.has(slug) || PARTNER_RESERVED.has(slug)) return "reserved";
  const key = skeleton(slug);
  if (PROTECTED_KEYS.some((w) => key.includes(w))) return "protected";
  return null;
}

/** The look-alike key stored unique, so `jup1ter` can't sit beside `jupiter`. */
export const partnerSlugKey = (slug: string): string => skeleton(slug);

// ---------- text ----------

/** Strips control and bidi-override characters and collapses spaces. Plain text only. */
export function cleanPartnerText(s: string): string {
  let out = "";
  for (const ch of s.normalize("NFC")) {
    const c = ch.codePointAt(0) as number;
    const control = c < 9 || (c > 10 && c < 32) || (c >= 0x7f && c <= 0x9f);
    const invisible =
      (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
    if (control || invisible || ch === "<" || ch === ">") continue;
    out += ch;
  }
  return out.replace(/[ \t]+/g, " ").trim();
}
const plain = (max: number, min = 0) =>
  z.string().transform(cleanPartnerText).pipe(z.string().min(min).max(max));

/** https links only, no credentials, no localhost or raw IPs. */
export function safeHttpsUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || host === "localhost" || /^[\d.]+$/.test(host) || host.includes(":"))
    return null;
  return u.toString().slice(0, PARTNER_LIMITS.linkMax);
}
const zLink = z
  .string()
  .max(PARTNER_LIMITS.linkMax)
  .transform((s, ctx) => {
    const ok = safeHttpsUrl(s);
    if (!ok) ctx.addIssue({ code: "custom", message: "Use a full https:// link" });
    return ok ?? "";
  });

// ---------- colour ----------

export const HEX_RE = /^#[0-9a-fA-F]{6}$/;
/** Used when a partner accent fails the contrast check: the Safecrack ink. */
export const FALLBACK_ACCENT = "#2a3140";
/** Surfaces the accent must stand out from, light and dark theme (see app/src/tokens.css bg-2). */
export const SURFACE_LIGHT = "#fdfdfe";
export const SURFACE_DARK = "#181b20";

function channel(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}
/** WCAG 2.2 relative luminance of a `#rrggbb` colour. */
export function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return (
    0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
  );
}
/** WCAG 2.2 contrast ratio, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
/**
 * The accent is used for fills, rings and rules (non-text, WCAG 1.4.11: 3:1) on both themes, so it
 * must stand out from the light and the dark surface. Text on top of an accent fill gets black or
 * white, whichever reads better (always at least 4.5:1).
 */
export function accentProblem(accent: string): string | null {
  if (!HEX_RE.test(accent)) return "Use a 6-digit hex colour like #3b82f6.";
  if (contrastRatio(accent, SURFACE_LIGHT) < 3)
    return "Too light: it would disappear on the light theme.";
  if (contrastRatio(accent, SURFACE_DARK) < 3)
    return "Too dark: it would disappear on the dark theme.";
  return null;
}
export interface ResolvedAccent {
  accent: string;
  /** `#000000` or `#ffffff`: text on an accent fill. */
  onAccent: string;
  /** True when the partner's colour failed and the fallback is shown. */
  fellBack: boolean;
}
export function resolveAccent(accent: string | null | undefined): ResolvedAccent {
  const ok = !!accent && accentProblem(accent) === null;
  const a = ok ? (accent as string).toLowerCase() : FALLBACK_ACCENT;
  const onAccent =
    contrastRatio(a, "#ffffff") >= contrastRatio(a, "#000000") ? "#ffffff" : "#000000";
  return { accent: a, onAccent, fellBack: !ok && !!accent };
}

// ---------- logo ----------

export type LogoType = "image/png" | "image/webp";
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** The type the bytes really are, from their first bytes, or null. Never trusts a header. */
export function sniffLogo(bytes: Uint8Array): LogoType | null {
  if (bytes.length < 16) return null;
  if (PNG.every((b, i) => bytes[i] === b)) return "image/png";
  const tag = (o: number, s: string) => [...s].every((ch, i) => bytes[o + i] === ch.charCodeAt(0));
  if (tag(0, "RIFF") && tag(8, "WEBP")) return "image/webp";
  return null;
}

// ---------- request and response schemas ----------

export const zBrandText = z.object({
  tagline: plain(PARTNER_LIMITS.taglineMax).default(""),
  description: plain(PARTNER_LIMITS.descriptionMax).default(""),
  accent: z.string().regex(HEX_RE, "Use a 6-digit hex colour like #3b82f6").optional(),
  links: z.array(zLink).max(PARTNER_LIMITS.linksMax).default([]),
});
export type BrandText = z.infer<typeof zBrandText>;

export const zApplyPartner = z.object({
  name: plain(PARTNER_LIMITS.nameMax, PARTNER_LIMITS.nameMin),
  slug: z.string().transform(normalizePartnerSlug),
  kind: z.enum(PARTNER_KINDS),
  brand: zBrandText.default({ tagline: "", description: "", links: [] }),
  /** Why Safecrack: shown to the admin only. */
  note: plain(300).default(""),
  turnstileToken: z.string().max(2048).optional(),
});
export type ApplyPartner = z.infer<typeof zApplyPartner>;

export const zUpdateBrand = zBrandText.partial();
export const zAddMember = z.object({ wallet: z.string().min(32).max(44) });

export const zCampaignRequest = z.object({
  title: plain(60, 3),
  /** A vault-modes theme or call set id the admin builds the vault from. */
  theme: z.string().regex(/^[a-z_]{2,24}$/),
  /** Unix seconds. */
  startsAt: z.number().int(),
  days: z.number().int().min(PARTNER_LIMITS.campaignDaysMin).max(PARTNER_LIMITS.campaignDaysMax),
  fundingPlan: plain(300, 3),
});
export type CampaignRequest = z.infer<typeof zCampaignRequest>;

export const zRewardConfig = z.object({
  played: z.object({
    xp: z.number().int().min(0).max(50),
    badge: plain(24).default(""),
  }),
  won: z.object({
    xp: z.number().int().min(0).max(200),
    badge: plain(24).default(""),
  }),
});
export type RewardConfig = z.infer<typeof zRewardConfig>;
export const NO_REWARDS: RewardConfig = {
  played: { xp: 0, badge: "" },
  won: { xp: 0, badge: "" },
};

export const zAnnouncementBody = z.object({
  title: plain(PARTNER_LIMITS.announcementTitleMax, 3),
  body: plain(PARTNER_LIMITS.announcementMax, 3),
});

export const zAdminDecision = z.object({
  decision: z.enum(["approve", "reject", "suspend", "reinstate"]),
  note: plain(300).default(""),
});
export const zAdminCampaignDecision = z.object({
  decision: z.enum(["activate", "reject", "end"]),
  /** The pool address once the admin made the vault (activate). */
  pool: z.string().min(32).max(44).optional(),
  note: plain(300).default(""),
});
export const zAdminAnnouncementDecision = z.object({
  decision: z.enum(["approve", "reject"]),
  note: plain(300).default(""),
});
export const zKeyGrant = z.object({
  keyId: z.string().regex(/^key_[0-9a-f]{16}$/),
  scopes: z.array(z.enum(PARTNER_SCOPES)).max(PARTNER_SCOPES.length),
});
export const rewardEventId = (campaign: string, wallet: string, kind: "played" | "won") =>
  `partner:${campaign}:${wallet}:${kind}`;

/** What anyone may see of an approved partner. No wallet, no note, no audit. */
export interface PublicPartner {
  slug: string;
  name: string;
  kind: PartnerKind;
  tagline: string;
  description: string;
  links: string[];
  hasLogo: boolean;
  accent: string;
  onAccent: string;
  followers: number;
  campaigns: PublicCampaign[];
}
export interface PublicCampaign {
  id: string;
  title: string;
  pool: string | null;
  startsAt: number;
  endsAt: number;
  status: CampaignStatus;
  /** Atomic units proven on chain from the partner's wallets. */
  funded: string;
  announcement: { title: string; body: string; at: number } | null;
}
