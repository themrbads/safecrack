// Owned by workstream: realtime. WebSocket fan-out via the VaultRoom Durable Object.
import deployment from "../../../../deployments/devnet.json";
import type { Env } from "../lib/env";
import { isPubkey } from "./chain";
import type { RealtimeEnv, VaultRoom } from "./vault-room";

export { ChatRoom } from "./chat-room";
export { VaultRoom } from "./vault-room";

/** Pools that get a live room: the deployed ones plus any in the REALTIME_POOLS var (comma list). */
export function isLivePool(env: Env, pool: string): boolean {
  if (!isPubkey(pool)) return false;
  const extra = ((env as RealtimeEnv & { REALTIME_POOLS?: string }).REALTIME_POOLS ?? "")
    .split(",")
    .map((x) => x.trim());
  return (
    pool === deployment.cryptoPool.address ||
    pool === deployment.sportsPool.address ||
    extra.includes(pool)
  );
}

export function vaultRoom(env: Env, pool: string): DurableObjectStub<VaultRoom> {
  const ns = env.VAULT_ROOM as unknown as DurableObjectNamespace<VaultRoom>;
  return ns.get(ns.idFromName(pool));
}

/**
 * Push a shared event (packages/shared/src/events.ts) to the vault's live room.
 * Indexer: every chain event. Relay: a TicketSubmitted with source "app" right after sending,
 * so watchers see a pending ticket before it lands. Safe to call twice (dedupe on event id).
 */
export async function publishVaultEvent(
  env: Env,
  event: unknown,
): Promise<{ ok: boolean; messages: number; reason?: string }> {
  const pool = (event as { data?: { pool?: unknown } } | null)?.data?.pool;
  if (typeof pool !== "string" || !isLivePool(env, pool))
    return { ok: false, messages: 0, reason: "unknown pool" };
  return vaultRoom(env, pool).publish(pool, event);
}
