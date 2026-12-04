// Owned by workstream: platform-core. Side effects after a ticket is relayed, run in waitUntil so
// they never slow the response. Realtime wires publishVaultEvent here once both are merged
// (a TicketSubmitted envelope with source "app" and id `${signature}:pending`).
import type { Address } from "@solana/kit";
import type { Env } from "../env";

export interface RelayedTicket {
  signature: string;
  owner: Address;
  pool: Address;
  round: Address;
  ticket: Address;
  picks: number;
}

export async function afterTicketRelayed(_env: Env, _ticket: RelayedTicket): Promise<void> {}
