import type { EventType } from "./events";

/**
 * Event names the Safecrack program emits (Anchor `emit!`, see idl/safecrack.json).
 * The first seven were live before chain-v2 and can never be renamed: an Anchor
 * event is identified on-chain by sha256("event:<Name>")[..8] (ADR 0004 D).
 */
export const PROGRAM_EVENTS = [
  "PoolCreated",
  "TicketEntered",
  "PriceRecorded",
  "ManualResolved",
  "RoundSettled",
  "RoundVoided",
  "Claimed",
  "RoundOpened",
  "PotFunded",
  "DuelCreated",
  "DuelAccepted",
  "DuelTicketLinked",
  "DuelSettled",
  "DuelCancelled",
  "TournamentCreated",
  "TournamentFunded",
  "TournamentRootPosted",
  "TournamentPrizeClaimed",
  "TournamentReclaimed",
] as const;

export type ProgramEvent = (typeof PROGRAM_EVENTS)[number];

/**
 * Which shared event type the indexer emits for each program event.
 * `null`: no shared type yet; store the decoded program event as-is until a
 * workstream that needs it adds a type to EVENT_TYPES (additively).
 */
export const CHAIN_EVENT_TYPE: Record<ProgramEvent, EventType | null> = {
  PoolCreated: "VaultCreated",
  TicketEntered: "TicketSubmitted",
  PriceRecorded: "PriceSnapshotRecorded",
  ManualResolved: null,
  RoundSettled: "VaultSettled",
  RoundVoided: "VaultVoided",
  Claimed: "PrizeClaimed",
  RoundOpened: "VaultOpened",
  PotFunded: "PotFunded",
  DuelCreated: null,
  DuelAccepted: null,
  DuelTicketLinked: null,
  DuelSettled: null,
  DuelCancelled: null,
  TournamentCreated: null,
  TournamentFunded: null,
  TournamentRootPosted: null,
  TournamentPrizeClaimed: null,
  TournamentReclaimed: null,
};

/** Anchor's JS EventParser returns names in lowerCamelCase ("ticketEntered"). */
export function programEventName(name: string): ProgramEvent | null {
  const upper = name.charAt(0).toUpperCase() + name.slice(1);
  return (PROGRAM_EVENTS as readonly string[]).includes(upper) ? (upper as ProgramEvent) : null;
}
