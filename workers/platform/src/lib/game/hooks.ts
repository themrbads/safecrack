// Owned by workstream: platform-core. Side effects after a ticket is relayed, run in waitUntil so
// they never slow the response and never fail the relay.
import type { EventData, EventEnvelope } from "@safecrack/shared/events";
import type { Address } from "@solana/kit";
import { publishVaultEvent } from "../../realtime";
import type { Env } from "../env";
import { log } from "../log";
import { type GameReads, getGameReads, roundAddress } from "./reads";

export interface RelayedTicket {
  signature: string;
  owner: Address;
  pool: Address;
  round: Address;
  ticket: Address;
  picks: number;
}

/**
 * The round's id, found among the rounds taking tickets (the enter data doesn't carry it).
 * Uses the per-isolate /state cache and memoized PDAs, so it's normally no RPC at all.
 */
async function roundIdOf(reads: GameReads, pool: Address, round: Address): Promise<number | null> {
  const state = await reads.state(undefined, pool);
  for (const r of state.taking) {
    if ((await roundAddress(pool, r.id)) === round) return r.id;
  }
  return null;
}

/** Where the hook reads rounds and publishes to; tests swap these. */
export interface HookDeps {
  reads: (env: Env) => GameReads;
  publish: typeof publishVaultEvent;
}

const liveDeps: HookDeps = { reads: getGameReads, publish: publishVaultEvent };

/** Tell the vault's live room about the ticket right away; the indexer confirms it later. */
export async function afterTicketRelayed(
  env: Env,
  t: RelayedTicket,
  deps: HookDeps = liveDeps,
): Promise<void> {
  try {
    const roundId = await roundIdOf(deps.reads(env), t.pool, t.round);
    if (roundId === null) {
      log("warn", "relayed ticket in a round not taking tickets", { signature: t.signature });
      return;
    }
    const event: EventEnvelope<"TicketSubmitted", EventData<"TicketSubmitted">> = {
      id: `${t.signature}:pending`,
      type: "TicketSubmitted",
      version: 1,
      occurredAt: new Date().toISOString(),
      source: "app",
      data: {
        pool: t.pool,
        roundId: String(roundId),
        ticket: t.ticket,
        owner: t.owner,
        picks: t.picks,
      },
    };
    const res = await deps.publish(env, event);
    if (!res.ok) log("warn", "pending ticket not published", { reason: res.reason });
  } catch (err) {
    log("warn", "pending ticket publish failed", { err: String(err) });
  }
}
