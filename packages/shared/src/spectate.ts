import { z } from "zod";
import { LEGS } from "./domain";

/**
 * Spectator mode (workstream: spectator-events, ADR 0025). Anyone, signed in or not, can watch a
 * vault. Everything here is public and the same for every viewer, so it is cached once.
 *
 * Privacy rule: counts only. No wallet, no list of players, and no crowd lean until the round has
 * enough tickets and players that one person's picks cannot be read from it.
 */

/** The six reactions. A closed set: nothing a user types ever reaches other viewers. */
export const SPECTATE_EMOJI = ["🔥", "😱", "🎯", "🙌", "😬", "💀"] as const;
export type SpectateEmoji = (typeof SPECTATE_EMOJI)[number];
export const isSpectateEmoji = (s: unknown): s is SpectateEmoji =>
  typeof s === "string" && (SPECTATE_EMOJI as readonly string[]).includes(s);

export const SPECTATE_LIMITS = {
  /** No crowd lean below this many tickets or this many distinct players. */
  leanMinTickets: 10,
  leanMinPlayers: 3,
  /** The snapshot is built at most this often per isolate. */
  snapshotCacheMs: 30_000,
  /** The app polls this often when the socket is not available. */
  pollMs: 20_000,
  /** One reaction per socket per this many ms; extras are dropped. */
  reactionEveryMs: 1_000,
  /** Reaction counts are sent to the room at most once per this window. */
  reactionWindowMs: 5_000,
  /** Largest count per emoji in one window. */
  reactionCountMax: 10_000,
  /** Recent settled rounds shown below the live one. */
  recentReveals: 3,
} as const;

/** Can the crowd's lean be shown for a round? */
export const leanVisible = (tickets: number, players: number): boolean =>
  tickets >= SPECTATE_LIMITS.leanMinTickets && players >= SPECTATE_LIMITS.leanMinPlayers;

const u64 = z.string().regex(/^\d+$/);

export const spectateLegSchema = z.object({
  /** Call text, e.g. "SOL ends higher". */
  label: z.string(),
  /** Share of tickets that said YES, 0 to 100; null while the lean is hidden. */
  yesPct: z.number().int().min(0).max(100).nullable(),
  /** Settled only: did this call resolve YES? */
  result: z.boolean().nullable(),
  /** The call is switched off in this vault. */
  off: z.boolean(),
});
export type SpectateLeg = z.infer<typeof spectateLegSchema>;

export const spectateRoundSchema = z.object({
  /** Round account address: the key of its chat room and its share link. */
  address: z.string(),
  roundId: z.number().int().nullable(),
  pool: z.string(),
  status: z.enum(["open", "locked", "settled", "voided"]),
  lockTs: z.number().int().nullable(),
  endTs: z.number().int().nullable(),
  tickets: z.number().int().min(0),
  /** Distinct wallets with a ticket in this round (hidden wallets included, as a number). */
  players: z.number().int().min(0),
  /** Pot in play-USDC base units: final once settled, else carry plus stakes. */
  pot: u64,
  /** Settled only. */
  winners: z.number().int().min(0).nullable(),
  share: u64.nullable(),
  resultMask: z.number().int().min(0).max(31).nullable(),
  legs: z.array(spectateLegSchema).max(LEGS),
  /** False while fewer than the minimum tickets or players are in. */
  leanShown: z.boolean(),
});
export type SpectateRound = z.infer<typeof spectateRoundSchema>;

export const spectateSnapshotSchema = z.object({
  /** What the URL asked for. */
  target: z.object({ kind: z.enum(["round", "pool"]), id: z.string() }),
  serverTime: z.number().int(),
  /** The round being watched. */
  round: spectateRoundSchema,
  /** Latest settled rounds of the same vault, newest first (not the watched one). */
  recent: z.array(spectateRoundSchema),
  /** Chat room for the comments: `vault:<round address>`. Read by anyone. */
  chatRoom: z.string(),
  /** The vault's live socket, `/api/v1/vaults/:pool/live`. */
  livePool: z.string(),
});
export type SpectateSnapshot = z.infer<typeof spectateSnapshotSchema>;

/** Reactions, on the chat socket. Client → room. */
export const reactFrame = z.object({ t: z.literal("react"), emoji: z.string().max(8) });

/** Room → clients, once per window, counts only. */
export interface ReactionsFrame {
  t: "reactions";
  counts: Partial<Record<SpectateEmoji, number>>;
}

/** The public link to a vault: stable, no wallet, no session. */
export const watchPath = (roundOrPool: string): string => `/watch/${roundOrPool}`;
