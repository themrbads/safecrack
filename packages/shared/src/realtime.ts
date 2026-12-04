import { z } from "zod";

/**
 * Live vault protocol (ADR 0002). One WebSocket per vault (pool) at
 * `/api/v1/vaults/:pool/live`, served by the VaultRoom Durable Object.
 *
 * Client → server: `hello` (once per connection, again after a gap) and `ping`.
 * Server → client: `snapshot`, then event messages (`ticket`, `pot`, `crowd`, `round`)
 * plus ephemeral `presence` and `pong`.
 *
 * ORDERING: event messages carry `seq`, which goes up by exactly 1 per event message in a room.
 * Ephemeral messages (`snapshot`, `presence`) carry the room's current `seq` without
 * advancing it, so a client that sees an event with `seq > lastSeq + 1` knows it missed one.
 * `pong` has no seq: the runtime answers pings without waking the room.
 *
 * Amounts are u64 play-USDC base units (6 decimals) as decimal strings, like the event envelope.
 */
export const REALTIME_VERSION = 1;

/** Exact text of a heartbeat. The room auto-responds with PONG_TEXT without waking up. */
export const PING_TEXT = '{"t":"ping"}';
export const PONG_TEXT = '{"t":"pong"}';

export const LIMITS = {
  /** Largest inbound client message, in bytes. Bigger ones are ignored. */
  maxInboundBytes: 1024,
  /** Inbound messages allowed per socket per window. Extra ones are ignored. */
  inboundPerWindow: 20,
  inboundWindowMs: 60_000,
  /** Past this many messages in one window the socket is closed (code 1008). */
  inboundHardCap: 60,
  /** Event messages kept for replay. */
  ringSize: 256,
  /** Newest tickets kept in the snapshot. */
  recentTickets: 30,
  /** Most sockets one room accepts; clients past it fall back to polling. */
  maxSockets: 2_000,
  /** At most one presence broadcast per this many ms. */
  presenceThrottleMs: 5_000,
  /** A pending (relayed, not yet on chain) ticket is dropped after this long. */
  pendingTtlMs: 90_000,
  /** A socket silent this long (no message, no auto-answered ping) is closed by the room. */
  socketIdleMs: 90_000,
  /** New sockets one IP may open per room per minute; past it the upgrade gets 429. */
  connectsPerIpPerMinute: 30,
} as const;

const u64 = z.string().regex(/^\d+$/);
const pubkey = z.string().min(32).max(44);

export const roundStatus = z.enum(["open", "locked", "settled", "voided"]);
export type RoundStatus = z.infer<typeof roundStatus>;

export const liveRound = z.object({
  roundId: u64,
  lockTs: z.number().int(),
  endTs: z.number().int(),
  status: roundStatus,
  tickets: z.number().int().min(0),
  /** Sum of stakes of confirmed tickets. */
  stakes: u64,
  /** Tickets per pick combination (32 entries, index = picks mask). */
  pickCounts: z.array(z.number().int().min(0)).length(32),
  resultMask: z.number().int().min(0).max(31).nullable(),
  /** Final pot once settled, else null (live pot = carry + stakes). */
  pot: u64.nullable(),
  winners: z.number().int().min(0).nullable(),
});
export type LiveRound = z.infer<typeof liveRound>;

export const ticketStatus = z.enum(["pending", "confirmed", "dropped"]);
export const liveTicket = z.object({
  ticket: pubkey,
  owner: pubkey,
  roundId: u64,
  picks: z.number().int().min(0).max(31),
  status: ticketStatus,
  /** Server time (ms) the room first saw it. */
  at: z.number().int(),
});
export type LiveTicket = z.infer<typeof liveTicket>;

export const vaultView = z.object({
  pool: pubkey,
  /** Stake per ticket, once read from chain. */
  stake: u64.nullable(),
  carry: u64,
  /** Open and locked rounds, plus the latest settled or voided one. Oldest first. */
  rounds: z.array(liveRound),
  /** Newest first. */
  tickets: z.array(liveTicket),
  watchers: z.number().int().min(0),
  /** Server ms of the last successful chain read; null before the first one. */
  chainSyncedAt: z.number().int().nullable(),
});
export type VaultView = z.infer<typeof vaultView>;

// ---- client → server

export const helloMessage = z.object({
  t: z.literal("hello"),
  v: z.literal(REALTIME_VERSION),
  /** Last event seq the client applied; omit on first connect. */
  lastSeq: z.number().int().min(0).optional(),
  /** Room epoch the lastSeq belongs to (from the snapshot). */
  epoch: z.string().max(64).optional(),
});
export const pingMessage = z.object({ t: z.literal("ping") });
export const clientMessage = z.discriminatedUnion("t", [helloMessage, pingMessage]);
export type ClientMessage = z.infer<typeof clientMessage>;

// ---- server → client

const seq = z.number().int().min(0);

export const snapshotMessage = z.object({
  t: z.literal("snapshot"),
  seq,
  /** Changes when the room's storage is reset; a lastSeq from another epoch is meaningless. */
  epoch: z.string(),
  /** Server clock (ms) for countdown sync. */
  serverTime: z.number().int(),
  vault: vaultView,
});
export const ticketMessage = z.object({ t: z.literal("ticket"), seq, ticket: liveTicket });
export const potMessage = z.object({
  t: z.literal("pot"),
  seq,
  roundId: u64,
  carry: u64,
  stakes: u64,
  /** carry + stakes. */
  total: u64,
  /** Change in total since the previous pot message for this round (may be negative). */
  delta: z.string().regex(/^-?\d+$/),
});
export const crowdMessage = z.object({
  t: z.literal("crowd"),
  seq,
  roundId: u64,
  tickets: z.number().int().min(0),
  pickCounts: z.array(z.number().int().min(0)).length(32),
});
export const roundMessage = z.object({ t: z.literal("round"), seq, round: liveRound });
export const presenceMessage = z.object({
  t: z.literal("presence"),
  seq,
  watchers: z.number().int(),
});
export const pongMessage = z.object({ t: z.literal("pong") });

export const serverMessage = z.discriminatedUnion("t", [
  snapshotMessage,
  ticketMessage,
  potMessage,
  crowdMessage,
  roundMessage,
  presenceMessage,
  pongMessage,
]);
export type ServerMessage = z.infer<typeof serverMessage>;
export type SnapshotMessage = z.infer<typeof snapshotMessage>;
export type TicketMessage = z.infer<typeof ticketMessage>;
export type PotMessage = z.infer<typeof potMessage>;
export type CrowdMessage = z.infer<typeof crowdMessage>;
export type RoundMessage = z.infer<typeof roundMessage>;
export type PresenceMessage = z.infer<typeof presenceMessage>;
/** Messages that advance seq and are kept for replay. */
export type EventMessage = TicketMessage | PotMessage | CrowdMessage | RoundMessage;
export const EVENT_MESSAGE_TYPES = ["ticket", "pot", "crowd", "round"] as const;
