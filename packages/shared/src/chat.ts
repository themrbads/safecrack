import { z } from "zod";

/**
 * Chat (workstream: chat, ADR 0015). Every room kind is served by one `ChatRoom` Durable Object
 * class, named by its room id. This file is shared by the Worker and the app.
 *
 * Room ids (contract 4 in docs/roadmap/briefs/wave3-contracts.md):
 *   global · vault:<pool> · asset:<SYMBOL> · tournament:<id> · community:<id> · group:<id>
 *   dm:<walletA>:<walletB>   (the two wallets sorted, so both sides name the same room)
 */
export const ROOM_KINDS = [
  "global",
  "vault",
  "asset",
  "tournament",
  "community",
  "group",
  "dm",
] as const;
export const roomKind = z.enum(ROOM_KINDS);
export type RoomKind = z.infer<typeof roomKind>;

/** Asset rooms that exist from day one (F5.2.10 to 12). More are added here. */
export const ASSET_ROOMS = ["SOL", "BTC"] as const;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SLUG = /^[A-Za-z0-9_-]{1,64}$/;
const SYMBOL = /^[A-Z0-9]{2,10}$/;

export const isWallet = (s: string): boolean => BASE58.test(s);

/** Sorted `a:b`, so a DM between two wallets has one id whoever starts it. */
export function dmRef(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

/**
 * Room id for a kind and its ref. Throws on a ref that doesn't fit the kind, so a bad id never
 * reaches `idFromName`. `dm` takes `"<walletA>:<walletB>"` in any order.
 */
export function roomIdFor(kind: RoomKind, ref?: string): string {
  switch (kind) {
    case "global":
      return "global";
    case "vault":
      if (ref && BASE58.test(ref)) return `vault:${ref}`;
      break;
    case "asset": {
      const sym = ref?.toUpperCase();
      if (sym && SYMBOL.test(sym)) return `asset:${sym}`;
      break;
    }
    case "tournament":
    case "community":
    case "group":
      if (ref && SLUG.test(ref)) return `${kind}:${ref}`;
      break;
    case "dm": {
      const [a, b, extra] = (ref ?? "").split(":");
      if (a && b && extra === undefined && a !== b && BASE58.test(a) && BASE58.test(b))
        return `dm:${dmRef(a, b)}`;
      break;
    }
  }
  throw new Error(`bad chat room ref for ${kind}: ${String(ref)}`);
}

/** The kind and ref of a room id, or null if it isn't one `roomIdFor` makes. */
export function parseRoomId(id: string): { kind: RoomKind; ref?: string } | null {
  if (id === "global") return { kind: "global" };
  const i = id.indexOf(":");
  if (i <= 0) return null;
  const kind = roomKind.safeParse(id.slice(0, i));
  if (!kind.success || kind.data === "global") return null;
  const ref = id.slice(i + 1);
  try {
    return roomIdFor(kind.data, ref) === id ? { kind: kind.data, ref } : null;
  } catch {
    return null;
  }
}

/** The two wallets of a DM room id. */
export function dmMembers(roomId: string): [string, string] | null {
  const p = parseRoomId(roomId);
  if (p?.kind !== "dm" || !p.ref) return null;
  const [a, b] = p.ref.split(":") as [string, string];
  return [a, b];
}

/** Sender id of messages the platform posts (announcements, joins, kicks). */
export const SYSTEM_SENDER = "system";
