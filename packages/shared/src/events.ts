import { z } from "zod";

/**
 * Event envelope shared by indexer, realtime and app.
 *
 * IDEMPOTENCY: chain events MUST use a deterministic id built by `chainEventId`,
 * i.e. `${signature}:${ixIndex}:${type}`, so replaying a transaction never creates
 * a second event. App events (source "app") may use any unique id (e.g. a UUID).
 * Consumers dedupe on `id`.
 */
export const EVENT_TYPES = [
  "VaultCreated",
  "VaultOpened",
  "VaultLocked",
  "TicketSubmitted",
  "TicketConfirmed",
  "PriceSnapshotRecorded",
  "VaultSettled",
  "VaultVoided",
  "WinnerIdentified",
  "PrizeClaimed",
  "PotFunded",
  "PrizePoolUpdated",
  "TournamentStarted",
  "TournamentCompleted",
  "AchievementUnlocked",
  "ReferralQualified",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];
export type EventSource = "chain" | "app";

export interface EventEnvelope<T extends EventType = EventType, D = unknown> {
  id: string;
  type: T;
  version: 1;
  /** ISO 8601 timestamp. */
  occurredAt: string;
  source: EventSource;
  data: D;
}

export function chainEventId(signature: string, ixIndex: number, type: EventType): string {
  return `${signature}:${ixIndex}:${type}`;
}

const pubkey = z.string().min(32).max(44);
const u64 = z.string().regex(/^\d+$/); // u64 as decimal string, JSON-safe
// `round` (the Round account address) is optional and additive; the indexer always sets it.
const roundRef = z.object({ pool: pubkey, roundId: u64, round: pubkey.optional() });

export const eventData = {
  VaultCreated: z.object({ pool: pubkey, creator: pubkey, poolId: z.number().int() }),
  VaultOpened: roundRef.extend({ lockTs: z.number().int(), endTs: z.number().int() }),
  VaultLocked: roundRef,
  TicketSubmitted: roundRef.extend({
    ticket: pubkey,
    owner: pubkey,
    picks: z.number().int().min(0).max(31),
  }),
  TicketConfirmed: roundRef.extend({
    ticket: pubkey,
    owner: pubkey,
    // Added by the indexer (optional, additive): the chain tx carries them.
    picks: z.number().int().min(0).max(31).optional(),
    poster: pubkey.optional(),
  }),
  PriceSnapshotRecorded: roundRef.extend({
    phase: z.enum(["start", "end"]),
    prices: z.array(
      z.object({ price: z.string(), expo: z.number().int(), publishTs: z.number().int() }),
    ),
  }),
  VaultSettled: roundRef.extend({
    resultMask: z.number().int().min(0).max(31),
    paidScore: z.number().int(),
    winners: z.number().int().min(0),
    share: u64,
    pot: u64,
  }),
  VaultVoided: roundRef.extend({ reason: z.string().optional() }),
  WinnerIdentified: roundRef.extend({ ticket: pubkey, owner: pubkey, score: z.number().int() }),
  PrizeClaimed: roundRef.extend({ ticket: pubkey, owner: pubkey, amount: u64 }),
  PotFunded: z.object({ pool: pubkey, funder: pubkey, amount: u64 }),
  PrizePoolUpdated: z.object({ pool: pubkey, carry: u64 }),
  TournamentStarted: z.object({ tournamentId: z.string() }),
  TournamentCompleted: z.object({ tournamentId: z.string() }),
  AchievementUnlocked: z.object({ user: pubkey, achievementId: z.string() }),
  // sharing-growth: a referred wallet's first indexed ticket passed the abuse checks. Source
  // "app", id `referral:<referred>` (one per referred wallet, ever). Progression grants XP/badges.
  ReferralQualified: z.object({
    referrer: pubkey,
    referred: pubkey,
    code: z.string(),
    campaign: z.string().nullable(),
    ticket: pubkey,
  }),
} satisfies Record<EventType, z.ZodType>;

function envelope<T extends EventType>(type: T) {
  return z.object({
    id: z.string().min(1),
    type: z.literal(type),
    version: z.literal(1),
    occurredAt: z.iso.datetime(),
    source: z.enum(["chain", "app"]),
    data: eventData[type],
  });
}

export const eventSchemas = Object.fromEntries(EVENT_TYPES.map((t) => [t, envelope(t)])) as {
  [T in EventType]: ReturnType<typeof envelope<T>>;
};

export type EventData<T extends EventType> = z.infer<(typeof eventData)[T]>;
export type SafecrackEvent = { [T in EventType]: EventEnvelope<T, EventData<T>> }[EventType];

/** Validates any event envelope by its `type`. */
export const safecrackEventSchema = z.discriminatedUnion(
  "type",
  EVENT_TYPES.map((t) => eventSchemas[t]) as unknown as [
    (typeof eventSchemas)["VaultCreated"],
    ...(typeof eventSchemas)[EventType][],
  ],
);
