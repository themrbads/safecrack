// Safety contract (owned by workstream: moderation). Types, label names, thresholds and zod
// schemas shared by the Worker (workers/platform/src/safety/) and the app (app/src/features/safety/).
// See docs/roadmap/briefs/wave3-contracts.md section 1 and docs/adr/0013-safety-model.md.
// Change additively only: new optional fields, new union members at the end.
import { z } from "zod";

// ---------- scopes ----------

export const SCOPE_KINDS = ["public", "community", "group", "tournament", "dm", "team"] as const;
export type ScopeKind = (typeof SCOPE_KINDS)[number];
/** Where something is posted. `public` has no id; every other kind names its room or group. */
export type ScopeRef = { kind: ScopeKind; id?: string };

const scopeId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_.:-]+$/, "letters, digits and _ . : - only");
export const zScopeRef = z.object({ kind: z.enum(SCOPE_KINDS), id: scopeId.optional() });

/** Sanctions issued by global moderators use this scope; they apply everywhere. */
export const GLOBAL_SCOPE = "global";

/** Stable string for a scope, used in D1 columns: "public", "community:abc", "dm:<room>". */
export function scopeKey(scope: ScopeRef): string {
  return scope.kind === "public" || !scope.id ? scope.kind : `${scope.kind}:${scope.id}`;
}

/** Inverse of scopeKey. "global" and unknown kinds give null. */
export function parseScopeKey(key: string): ScopeRef | null {
  const i = key.indexOf(":");
  const kind = (i < 0 ? key : key.slice(0, i)) as ScopeKind;
  if (!SCOPE_KINDS.includes(kind)) return null;
  if (i < 0) return { kind };
  const id = key.slice(i + 1);
  return scopeId.safeParse(id).success ? { kind, id } : null;
}

// ---------- verdicts ----------

export const INTERACT_ACTIONS = ["follow", "dm", "reply", "mention", "react", "invite"] as const;
export type InteractAction = (typeof INTERACT_ACTIONS)[number];

export const POST_KINDS = ["post", "reply", "message"] as const;
export type PostKind = (typeof POST_KINDS)[number];

/**
 * Why a write was refused. `guidelines`: the actor hasn't accepted the current
 * GUIDELINES_VERSION yet (the app shows the guidelines, then POST /api/v1/safety/guidelines).
 */
export const REFUSAL_REASONS = [
  "blocked",
  "sanctioned",
  "privacy",
  "rate",
  "held",
  "guidelines",
] as const;
export type RefusalReason = (typeof REFUSAL_REASONS)[number];
export type Verdict = { ok: true } | { ok: false; reason: RefusalReason };

/**
 * The one message a client sees when a block (either way) or a missing user stops an action.
 * A blocked pair must not learn who blocked whom, so blocked and non-existent answer identically.
 */
export const NOT_AVAILABLE = "Not available";

/** Plain-language messages for the other refusals (shown as-is in the app). */
export const REFUSAL_MESSAGES: Record<RefusalReason, string> = {
  blocked: NOT_AVAILABLE,
  privacy: NOT_AVAILABLE,
  sanctioned: "You can't do that right now because of a moderation action. See Settings, Safety.",
  rate: "Slow down a little. New accounts can post a few times a day until they play a vault.",
  held: "This is waiting for a moderator to look at it.",
  guidelines: "Please read and accept the community guidelines first.",
};

// ---------- content checks ----------

/** Content kinds that have an adapter (who owns them: discussions, chat, communities, profiles-stats). */
export const CONTENT_KINDS = ["post", "message", "community", "profile", "team"] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];

/** What is being checked by checkContent (a reply is a post kind for adapters). */
export const CHECK_KINDS = ["post", "reply", "message", "community", "profile"] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

export const CONTENT_LABELS = [
  "many_links",
  "unknown_domain",
  "shortener",
  "link_new_account",
  "scam_phrase",
  "wallet_address",
  "caps",
  "flood",
  "mass_mention",
  "repeat_text",
  "repeat_across",
  "new_account",
  "classifier",
] as const;
export type ContentLabel = (typeof CONTENT_LABELS)[number];

export type ContentVerdict = "allow" | "hold" | "block";

export interface ContentCheckInput {
  wallet: string;
  scope: ScopeRef;
  kind: CheckKind;
  text: string;
  /** Links the client sent separately (e.g. a link field); links inside `text` are found anyway. */
  links?: string[];
}

export interface ContentCheckResult {
  verdict: ContentVerdict;
  labels: string[];
  /** 0 to 1. */
  score: number;
}

/**
 * The only place the thresholds live: allow below `hold`, hold from `hold` up to `block`
 * (hidden from everyone but the author, queued for moderators), block from `block` up.
 */
export const SAFETY_THRESHOLDS = { hold: 0.4, block: 0.8 } as const;

export function verdictFor(score: number): ContentVerdict {
  if (score >= SAFETY_THRESHOLDS.block) return "block";
  if (score >= SAFETY_THRESHOLDS.hold) return "hold";
  return "allow";
}

// ---------- roles and permissions ----------

export const PERMISSIONS = [
  "remove_content",
  "warn",
  "mute",
  "ban",
  "pin",
  "edit_rules",
  "manage_roles",
  "view_reports",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Roles inside one scope (communities, groups). */
export type ScopeRole = "owner" | "admin" | "mod" | "member";
/** Site-wide roles: ADMIN_WALLETS and the `moderators` table. */
export type GlobalRole = "global_admin" | "global_mod";
export type Role = ScopeRole | GlobalRole;

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  global_admin: PERMISSIONS,
  global_mod: ["remove_content", "warn", "mute", "ban", "pin", "view_reports"],
  owner: PERMISSIONS,
  admin: ["remove_content", "warn", "mute", "ban", "pin", "edit_rules", "view_reports"],
  mod: ["remove_content", "warn", "mute", "pin", "view_reports"],
  member: [],
};

export function permissionsFor(role: Role | null | undefined): readonly Permission[] {
  return role ? ROLE_PERMISSIONS[role] : [];
}

// ---------- sanctions, reports, appeals ----------

export const SANCTION_KINDS = ["remove", "warn", "mute", "ban"] as const;
export type SanctionKind = (typeof SANCTION_KINDS)[number];

/** Temporary mute lengths in seconds. Bans take an optional expiry instead. */
export const MUTE_DURATIONS = { "15m": 900, "1h": 3600, "24h": 86_400, "7d": 604_800 } as const;
export type MuteDuration = keyof typeof MUTE_DURATIONS;

/** Reason codes, shared by reports (what the reporter saw) and actions (why a moderator acted). */
export const REASON_CODES = [
  "spam",
  "scam",
  "harassment",
  "hate",
  "doxxing",
  "impersonation",
  "sexual",
  "financial_advice",
  "off_topic",
  "other",
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

export const REPORT_STATUSES = ["open", "actioned", "dismissed"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export const APPEAL_STATUSES = ["open", "upheld", "reversed"] as const;
export type AppealStatus = (typeof APPEAL_STATUSES)[number];

/** Bump when the rules text in app/src/features/safety/guidelines.ts changes in substance. */
export const GUIDELINES_VERSION = 1;

/** An action can be appealed for this long; the removed text is kept the same time. */
export const APPEAL_WINDOW_DAYS = 30;

export const REPORT_NOTE_MAX = 300;
export const APPEAL_TEXT_MAX = 500;

export const zReportBody = z.object({
  targetKind: z.enum(CONTENT_KINDS),
  targetId: z.string().min(1).max(128),
  reason: z.enum(REASON_CODES),
  note: z.string().max(REPORT_NOTE_MAX).optional(),
});
export type ReportBody = z.infer<typeof zReportBody>;

export const zAppealBody = z.object({
  sanctionId: z.number().int().positive(),
  text: z.string().trim().min(1).max(APPEAL_TEXT_MAX),
});
export type AppealBody = z.infer<typeof zAppealBody>;

export const zGuidelinesBody = z.object({ version: z.number().int().positive() });

// ---------- moderator API bodies ----------

const zNote = z.string().trim().max(REPORT_NOTE_MAX).optional();

export const zRemoveBody = z.object({
  targetKind: z.enum(CONTENT_KINDS),
  targetId: z.string().min(1).max(128),
  reason: z.enum(REASON_CODES),
  note: zNote,
});

const zSanctionFields = z.object({
  /** Site moderators may name a wallet; everyone else names the thing that was reported. */
  wallet: z.string().min(32).max(44).optional(),
  /** "global" (global staff) or a scope key such as "community:abc". With targetKind and targetId the scope comes from the reported thing. */
  scope: z.string().min(1).max(80).optional(),
  targetKind: z.enum(CONTENT_KINDS).optional(),
  targetId: z.string().min(1).max(128).optional(),
  kind: z.enum(["warn", "mute", "ban"]),
  reason: z.enum(REASON_CODES),
  note: zNote,
  duration: z.enum(["15m", "1h", "24h", "7d"]).optional(),
  /** Bans only: days until it ends. Leave out for a ban with no end. */
  banDays: z.number().int().min(1).max(365).optional(),
});
export const zSanctionBody = zSanctionFields.refine(
  (b) => (b.wallet && b.scope) || (b.targetKind && b.targetId),
  "Name a wallet and scope, or the reported thing",
);

export const zResolveBody = z.object({
  status: z.enum(["actioned", "dismissed"]),
  reason: z.enum(REASON_CODES).or(z.literal("no_violation")),
});

export const zLiftBody = z.object({ reason: z.string().trim().min(1).max(80) });

export const zAppealDecision = z.object({
  outcome: z.enum(["upheld", "reversed"]),
  note: zNote,
});
