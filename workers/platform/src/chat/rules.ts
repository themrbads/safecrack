// Owned by workstream: chat. What each room kind allows (F5.2.01 to 30), as pure code so one
// table test covers every kind. The async lookups that feed it live in access.ts.
import { CHAT_LIMITS, type RoomKind, type RoomStatus } from "@safecrack/shared/chat";

export interface KindRules {
  /** Signed-out visitors may read (history and socket). */
  readPublic: boolean;
  /** Only members (chat_members, status active) read and write. */
  membersOnly: boolean;
  /** Messages kept in the room: a ring of this many (every kind is bounded). */
  keep: number;
  /** Minimum gap between two messages from one wallet. */
  slowModeMs: number;
  /** Most members (groups, DMs); null for open rooms. */
  maxMembers: number | null;
  /** Read receipts can be on (DMs, and groups up to 20 members). */
  receipts: boolean;
  /** The scope moderation's canPostIn, sanctions and policies use. */
  scope: "public" | "community" | "group" | "tournament" | "dm" | "team";
}

export const KIND_RULES: Record<RoomKind, KindRules> = {
  global: {
    readPublic: true,
    membersOnly: false,
    keep: CHAT_LIMITS.globalKeep,
    slowModeMs: CHAT_LIMITS.globalSlowModeMs,
    maxMembers: null,
    receipts: false,
    scope: "public",
  },
  vault: {
    readPublic: true,
    membersOnly: false,
    keep: CHAT_LIMITS.publicKeep,
    slowModeMs: 0,
    maxMembers: null,
    receipts: false,
    scope: "public",
  },
  asset: {
    readPublic: true,
    membersOnly: false,
    keep: CHAT_LIMITS.publicKeep,
    slowModeMs: 0,
    maxMembers: null,
    receipts: false,
    scope: "public",
  },
  tournament: {
    readPublic: true,
    membersOnly: false,
    keep: CHAT_LIMITS.publicKeep,
    slowModeMs: 0,
    maxMembers: null,
    receipts: false,
    scope: "tournament",
  },
  community: {
    readPublic: true, // private communities say no through the community scope policy
    membersOnly: false,
    keep: CHAT_LIMITS.publicKeep,
    slowModeMs: 0,
    maxMembers: null,
    receipts: false,
    scope: "community",
  },
  group: {
    readPublic: false,
    membersOnly: true,
    keep: CHAT_LIMITS.groupKeep,
    slowModeMs: 0,
    maxMembers: CHAT_LIMITS.groupMembersMax,
    receipts: true,
    scope: "group",
  },
  // Team chat: only the team's active members read or write, decided by the `team` scope policy
  // (closed until teams registers it). The roster is the membership, so no chat_members rows.
  team: {
    readPublic: false,
    membersOnly: false,
    keep: CHAT_LIMITS.groupKeep,
    slowModeMs: 0,
    maxMembers: null,
    receipts: false,
    scope: "team",
  },
  dm: {
    readPublic: false,
    membersOnly: true,
    keep: CHAT_LIMITS.dmKeep,
    slowModeMs: 0,
    maxMembers: 2,
    receipts: true,
    scope: "dm",
  },
};

export type MemberStatus = "active" | "invited" | "request" | "declined" | "left" | "removed";
export type MemberRole = "owner" | "admin" | "member";

/** Everything the rules need to know about one reader or writer in one room. */
export interface AccessInput {
  kind: RoomKind;
  wallet: string | null;
  status: RoomStatus;
  readOnly: boolean;
  /** Their chat_members row, if any. */
  member: { status: MemberStatus; role: MemberRole } | null;
  /** The scope policy's answer (community privacy, tournament participants). Default true. */
  policyRead?: boolean;
  policyWrite?: boolean;
  /** Global staff (ADMIN_WALLETS) or the scope's moderators: may post in read-only rooms. */
  staff?: boolean;
}

export function canRead(a: AccessInput): boolean {
  const r = KIND_RULES[a.kind];
  if (a.status === "closed") return false;
  if (r.membersOnly) {
    // A DM recipient who hasn't accepted a request can read it (to decide); a sender can read
    // their own request. A group invitee sees the group's name and size (the groups route), not
    // its messages: only members read. Declined, left, removed and expired can't.
    const s = a.member?.status;
    return !!a.wallet && (s === "active" || (a.kind === "dm" && s === "request"));
  }
  if (a.policyRead === false) return false;
  return r.readPublic || !!a.wallet;
}

export type WriteRefusal = "signed_out" | "read_only" | "not_available";

/** Null when the wallet may post now, else why not (the room says `read_only` or `not_available`). */
export function writeRefusal(a: AccessInput): WriteRefusal | null {
  if (!a.wallet) return "signed_out";
  if (!canRead(a)) return "not_available";
  const r = KIND_RULES[a.kind];
  if (r.membersOnly && a.member?.status !== "active") {
    // A pending DM request: the sender is active, the recipient is "request" until accepting.
    return a.member?.status === "request" ? "read_only" : "not_available";
  }
  if (a.status !== "open") return "read_only";
  if (a.readOnly && !a.staff && a.member?.role !== "owner" && a.member?.role !== "admin")
    return "read_only";
  if (a.policyWrite === false) return "not_available";
  return null;
}

export const canWrite = (a: AccessInput): boolean => writeRefusal(a) === null;

/** Read receipts in this room, given its member count. */
export function receiptsOn(kind: RoomKind, members: number): boolean {
  if (!KIND_RULES[kind].receipts) return false;
  return kind === "dm" || members <= CHAT_LIMITS.receiptsMaxMembers;
}

/** The moderation scope for a room. DM ids are too long for scope ids; all DMs share "dm". */
export function scopeFor(
  kind: RoomKind,
  ref?: string | null,
): { kind: KindRules["scope"]; id?: string } {
  const scope = KIND_RULES[kind].scope;
  if (scope === "public" || scope === "dm" || !ref) return { kind: scope };
  return { kind: scope, id: ref };
}
