// Security and compliance contract (workstream: security-compliance). Shared by the Worker
// (workers/platform/src/security/) and the app (app/src/features/legal/, features/play-limits/).
// Change additively only. Every feature here is off unless its Worker var is exactly "on".
import { z } from "zod";

/**
 * Version of the Terms, Privacy Policy, Cookie note and Responsible Play page. Bump it (a date)
 * whenever any of the four texts changes in a way a player should see again. The texts are a
 * draft until Heris or Isaac reads them (docs/roadmap/HUMAN-NEEDED.md).
 */
export const LEGAL_VERSION = "2026-12-07";

export const LEGAL_DOCS = ["terms", "privacy", "cookies", "responsible-play"] as const;
export type LegalDoc = (typeof LEGAL_DOCS)[number];

/** Exact age-gate copy (brief: security-compliance, section 7). */
export const AGE_GATE_COPY = {
  notice:
    "Safecrack is a play-money game on Solana devnet. Play-USDC has no cash value and cannot be withdrawn. You must be 18 or older to play.",
  checkbox: "I am 18 or older and I have read the Terms and Privacy Policy",
  selfDeclaration: "This is a self-declaration. Safecrack does not check ID documents.",
} as const;

// ---------- play limits ----------

export const REMINDER_MINUTES = [30, 60, 90] as const;
export type ReminderMinutes = (typeof REMINDER_MINUTES)[number];
/** Cool-off lengths in hours: 24 h, 7 days, 30 days. They cannot be ended early. */
export const COOL_OFF_HOURS = [24, 168, 720] as const;
export type CoolOffHours = (typeof COOL_OFF_HOURS)[number];
/** A raised or removed limit takes effect after this many seconds; a lowered one at once. */
export const LIMIT_RAISE_DELAY_SECS = 24 * 3600;
export const MAX_DAILY_TICKETS = 500;

/** What the player chose. `null` = no limit. */
export interface PlayLimitSettings {
  dailyTickets: number | null;
  reminderMinutes: ReminderMinutes | null;
}

export interface PlayLimitsState {
  /** Worker var FEATURE_PLAY_LIMITS is "on". When false the other fields are defaults. */
  enabled: boolean;
  /** The limits in force right now. */
  limits: PlayLimitSettings;
  /** A raise or removal waiting out its 24 h delay, with the unix second it starts. */
  pending: { limits: PlayLimitSettings; effectiveAt: number } | null;
  /** Tickets relayed today (UTC) for this wallet. */
  ticketsToday: number;
  /** Unix second the cool-off ends, or null when not cooling off. */
  coolOffUntil: number | null;
  /** Server clock, unix seconds, so the app can show "ends on" without trusting its own clock. */
  now: number;
}

export const zPlayLimitsUpdate = z.object({
  dailyTickets: z.number().int().min(1).max(MAX_DAILY_TICKETS).nullable().optional(),
  reminderMinutes: z
    .union([z.literal(30), z.literal(60), z.literal(90)])
    .nullable()
    .optional(),
});
export type PlayLimitsUpdate = z.infer<typeof zPlayLimitsUpdate>;

export const zCoolOff = z.object({
  hours: z.union([z.literal(24), z.literal(168), z.literal(720)]),
});

/** `details.reason` of the 403 that /game/prepare, /game/relay and /game/faucet answer. */
export type PlayLimitRefusal = {
  reason: "cool_off" | "daily_limit";
  /** Unix second the lock ends (cool-off) or the next UTC midnight (daily limit). */
  until: number;
};

// ---------- legal acceptance and public config ----------

export const zLegalAccept = z.object({
  version: z.string().min(1).max(32),
  over18: z.literal(true),
});

export interface LegalStatus {
  /** Worker var FEATURE_AGE_GATE is "on". */
  enabled: boolean;
  version: string;
  accepted: boolean;
  acceptedAt: number | null;
}

/** GET /api/v1/security/config (public, cacheable): which switches the app should honour. */
export interface SecurityConfig {
  ageGate: boolean;
  playLimits: boolean;
  legalVersion: string;
}
