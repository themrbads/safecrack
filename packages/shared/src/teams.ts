/**
 * Teams (roadmap Part 3.5, owned by workstream: teams, ADR 0033). Off-chain and no money.
 *
 * Roles, limits, branding presets, the role matrix (`canDo`, `canSetRole`, `canRemove`), request
 * bodies and the pure scoring (`scoreTeam`, `milli`, `rankScore`) shared by the Worker and the
 * app. Change additively only: new optional fields, new list members at the end.
 */
import { z } from "zod";
import { containsProtectedWord, RESERVED_SLUGS, skeleton } from "./communities";
import { ALL_LEGS_MASK, LEGS } from "./domain";
import type { ProfileCard } from "./handles";
import { wilsonLowerBound } from "./stats";

export const TEAM_ROLES = ["captain", "officer", "member"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

/** invited rows exist only for handle invites that were accepted into a pending state (unused today). */
export const TEAM_MEMBER_STATUSES = ["active", "left", "removed"] as const;
export type TeamMemberStatus = (typeof TEAM_MEMBER_STATUSES)[number];

/** held: name, tag or bio is waiting for review, so the team is private. */
export const TEAM_STATUSES = ["active", "held", "disbanded"] as const;
export type TeamStatus = (typeof TEAM_STATUSES)[number];

export const TEAM_VISIBILITIES = ["public", "private"] as const;
export type TeamVisibility = (typeof TEAM_VISIBILITIES)[number];

export const MATCH_STATUSES = [
  "proposed",
  "accepted",
  "live",
  "final",
  "declined",
  "cancelled",
] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];

/** Fixed colour presets. The app maps each id to design tokens; no free-form colours. */
export const TEAM_COLOURS = [
  "ember",
  "ocean",
  "forest",
  "violet",
  "rose",
  "gold",
  "slate",
  "mint",
] as const;
export type TeamColour = (typeof TEAM_COLOURS)[number];

/** Fixed emblem presets (no uploads, so no image moderation). The app draws each id. */
export const TEAM_EMBLEMS = [
  "vault",
  "bolt",
  "shield",
  "crown",
  "star",
  "flame",
  "wave",
  "leaf",
  "gem",
  "key",
  "target",
  "compass",
] as const;
export type TeamEmblem = (typeof TEAM_EMBLEMS)[number];

/** Free-tier sizing. The reasons are in ADR 0033. */
export const TEAM_LIMITS = {
  slugMin: 3,
  slugMax: 32,
  nameMin: 3,
  nameMax: 32,
  tagMin: 2,
  tagMax: 5,
  bioMax: 280,
  membersMax: 25,
  officersMax: 3,
  /** A team needs this many active members to be ranked or to play a match. */
  minRanked: 3,
  ownedMax: 1,
  joinedMax: 3,
  createPerDay: 1,
  invitesPerDay: 10,
  inviteTtlSecs: 7 * 86_400,
  linkMaxUses: 25,
  removalsPerDay: 10,
  /** Rounds with 3 or more players needed before a team appears on a board. */
  roundsToRank: 5,
  /** After leaving a team a wallet cannot be re-invited by it for this long. */
  rejoinCooldownSecs: 86_400,
  /** Open matches a team can be in (any side) before it must finish or cancel one. */
  pendingMatchesMax: 3,
  /** Unanswered proposals one team can have waiting (more than it can send, so sybil teams can't fill its inbox). */
  incomingMatchesMax: 10,
  matchRounds: [5, 10] as const,
  /** A proposal may start from 15 minutes to 7 days ahead. */
  matchStartMinSecs: 15 * 60,
  matchStartMaxSecs: 7 * 86_400,
  /** An unanswered proposal expires after this long. */
  matchAnswerSecs: 3 * 86_400,
  /** A match that cannot finish (too few rounds) is closed this long after its start. */
  matchLiveMaxSecs: 3 * 86_400,
  /** Same captain pair cannot be proposed to again for this long after a decline. */
  redeclineSecs: 86_400,
  historyMax: 100,
  boardSize: 50,
  /** Seconds the public directory and board answers may be cached. */
  cacheSecs: 30,
} as const;

// ---------- role matrix ----------

export const TEAM_ACTIONS = [
  "read",
  "post",
  "invite",
  "remove_member",
  "remove_officer",
  "set_role",
  "edit",
  "match",
  "transfer",
  "disband",
  "leave",
] as const;
export type TeamAction = (typeof TEAM_ACTIONS)[number];

const MATRIX: Record<TeamAction, readonly TeamRole[]> = {
  read: ["captain", "officer", "member"],
  post: ["captain", "officer", "member"],
  invite: ["captain", "officer"],
  remove_member: ["captain", "officer"],
  remove_officer: ["captain"],
  set_role: ["captain"],
  edit: ["captain"],
  match: ["captain"],
  transfer: ["captain"],
  disband: ["captain"],
  // The captain must transfer or disband first.
  leave: ["officer", "member"],
};

/** May `role` (null: not an active member) do `action` in the team? */
export function canDo(role: TeamRole | null, action: TeamAction): boolean {
  return role !== null && MATRIX[action].includes(role);
}

/** Who may be removed by whom: the captain removes anyone else, an officer only plain members. */
export function canRemove(actor: TeamRole | null, target: TeamRole | null): boolean {
  if (!actor || !target || target === "captain") return false;
  return target === "officer" ? canDo(actor, "remove_officer") : canDo(actor, "remove_member");
}

/** Only the captain sets roles, only between officer and member (captaincy moves by transfer). */
export function canSetRole(actor: TeamRole | null, target: TeamRole | null, to: TeamRole): boolean {
  if (!canDo(actor, "set_role") || !target || target === "captain") return false;
  return to === "officer" || to === "member";
}

// ---------- names, slugs, tags ----------

export type TeamNameProblem = "length" | "chars" | "protected";
export const TEAM_NAME_PROBLEMS: Record<TeamNameProblem, string> = {
  length: `Use ${TEAM_LIMITS.nameMin} to ${TEAM_LIMITS.nameMax} characters.`,
  chars: "Use letters, numbers, spaces and . - _ ' only.",
  protected: "That name is reserved.",
};
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._'-]*$/u;

export function teamNameProblem(
  name: string,
  opts: { admin?: boolean } = {},
): TeamNameProblem | null {
  const n = name.trim();
  if (n.length < TEAM_LIMITS.nameMin || n.length > TEAM_LIMITS.nameMax) return "length";
  if (!NAME_RE.test(n)) return "chars";
  if (!opts.admin && containsProtectedWord(n)) return "protected";
  return null;
}

export type TeamSlugProblem = "length" | "chars" | "reserved";
export const TEAM_SLUG_PROBLEMS: Record<TeamSlugProblem, string> = {
  length: `Use ${TEAM_LIMITS.slugMin} to ${TEAM_LIMITS.slugMax} characters.`,
  chars: "Use lowercase letters, numbers, - and _ only.",
  reserved: "That address is reserved.",
};

export function teamSlugProblem(slug: string): TeamSlugProblem | null {
  if (slug.length < TEAM_LIMITS.slugMin || slug.length > TEAM_LIMITS.slugMax) return "length";
  if (!/^[a-z0-9_-]+$/.test(slug)) return "chars";
  if (
    RESERVED_SLUGS.has(slug) ||
    ["new", "manage", "matches", "leaderboard", "mine"].includes(slug)
  ) {
    return "reserved";
  }
  return null;
}

/** "Red Foxes!" -> "red-foxes". Used when the creator gives no address. */
export function slugFromName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, TEAM_LIMITS.slugMax);
}

/** The key two names must not share ("Red Foxes", "red_foxes" and "R3d F0xes" fold together). */
export const teamNameKey = (name: string): string => skeleton(name);

export const normalizeTag = (tag: string): string => tag.trim().toUpperCase();

/** A team id is random lowercase letters and digits, safe as a chat room ref and scope id. */
export const TEAM_ID_RE = /^[a-z0-9]{10}$/;
export const teamScopeKey = (id: string): string => `team:${id}`;

// ---------- request bodies ----------

const plain = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
    .regex(/^[^<>\u0000-\u001f\u007f]*$/, "plain text only");

export const zTeamTag = z
  .string()
  .transform(normalizeTag)
  .pipe(z.string().regex(/^[A-Z0-9]+$/, "letters and numbers only"))
  .pipe(z.string().min(TEAM_LIMITS.tagMin).max(TEAM_LIMITS.tagMax));

export const zCreateTeam = z.object({
  name: plain(TEAM_LIMITS.nameMax).pipe(z.string().min(TEAM_LIMITS.nameMin)),
  slug: z.string().trim().toLowerCase().max(TEAM_LIMITS.slugMax).optional(),
  tag: zTeamTag,
  colour: z.enum(TEAM_COLOURS),
  emblem: z.enum(TEAM_EMBLEMS),
  bio: plain(TEAM_LIMITS.bioMax).default(""),
  visibility: z.enum(TEAM_VISIBILITIES).default("public"),
});
export type CreateTeam = z.infer<typeof zCreateTeam>;

export const zUpdateTeam = z
  .object({
    name: plain(TEAM_LIMITS.nameMax).pipe(z.string().min(TEAM_LIMITS.nameMin)),
    tag: zTeamTag,
    colour: z.enum(TEAM_COLOURS),
    emblem: z.enum(TEAM_EMBLEMS),
    bio: plain(TEAM_LIMITS.bioMax),
    visibility: z.enum(TEAM_VISIBILITIES),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change");
export type UpdateTeam = z.infer<typeof zUpdateTeam>;

/** Invite by claimed handle (with or without the @). The answer never says whether it exists. */
export const zInviteHandle = z.object({
  handle: z
    .string()
    .trim()
    .transform((s) => s.replace(/^@/, "").toLowerCase())
    .pipe(z.string().min(2).max(32)),
});
export const zCreateLink = z.object({
  maxUses: z.number().int().min(1).max(TEAM_LIMITS.linkMaxUses).default(TEAM_LIMITS.linkMaxUses),
});
/** A member is addressed by the opaque `ref` the roster gave out, never a wallet. */
export const zMemberRef = z.object({ ref: z.string().min(8).max(300) });
export const zSetRole = zMemberRef.extend({ role: z.enum(["officer", "member"]) });
export const zJoinCode = z.object({ code: z.string().regex(/^[A-Za-z0-9]{16}$/) });

export const zProposeMatch = z.object({
  opponent: z.string().trim().toLowerCase().min(TEAM_LIMITS.slugMin).max(TEAM_LIMITS.slugMax),
  rounds: z.union([z.literal(5), z.literal(10)]),
  /** Unix seconds. */
  startsAt: z.number().int().positive(),
});
export const zAnswerMatch = z.object({ accept: z.boolean() });

// ---------- API shapes ----------

export interface TeamSummary {
  id: string;
  slug: string;
  name: string;
  tag: string;
  colour: TeamColour;
  emblem: TeamEmblem;
  visibility: TeamVisibility;
  memberCount: number;
  /** null until the team has played enough rounds. */
  rank: number | null;
}

export interface TeamStatsView {
  /** Rounds with 3 or more players that counted. */
  rounds: number;
  /** Accuracy over the counted calls, 0..1, or null before any. */
  accuracy: number | null;
  /** Conservative accuracy the boards sort by (Wilson lower bound), or null. */
  rankScore: number | null;
  ranked: boolean;
}

export interface TeamMemberView {
  /** Opaque: pass back to manage this member. Never a wallet. */
  ref: string;
  role: TeamRole;
  joinedAt: number;
  /** The player's card without its wallet: team pages never show an address. */
  card: Omit<ProfileCard, "wallet">;
  /** True for the signed-in viewer's own row. */
  you: boolean;
}

export interface TeamHistoryItem {
  id: number;
  kind: "created" | "match" | "milestone" | "badge" | "disbanded";
  text: string;
  at: number;
}

export interface TeamPage {
  team: TeamSummary & { bio: string; createdAt: number; status: TeamStatus };
  /** The viewer's role, or null (a visitor). */
  viewerRole: TeamRole | null;
  stats: { week: TeamStatsView; all: TeamStatsView };
  /** Only for members of a private team; otherwise the roster of a public team. Empty for visitors of private ones. */
  members: TeamMemberView[];
  history: TeamHistoryItem[];
}

export interface TeamMatchView {
  id: string;
  a: TeamSummary;
  b: TeamSummary;
  rounds: number;
  startsAt: number;
  status: MatchStatus;
  /** Score in points (sum of round scores) once rounds are counted. */
  aScore: number;
  bScore: number;
  roundsDone: number;
  /** Round by round, so a live match shows the race. */
  perRound: { n: number; a: number; b: number }[];
  winner: "a" | "b" | "draw" | null;
}

/** A row of the directory or the team board. */
export interface TeamBoardRow {
  team: TeamSummary;
  stats: TeamStatsView;
}

/** GET /teams/mine */
export interface TeamsMine {
  teams: { team: TeamSummary; role: TeamRole }[];
  /** Handle invites waiting for the signed-in player. */
  invites: { id: number; team: TeamSummary; expiresAt: number }[];
}

/** One open invite on the manage screen. A link's `code` is only given to captain and officers. */
export interface TeamInviteView {
  id: number;
  kind: "handle" | "link";
  /** Handle invites: the invited player's card without a wallet. */
  card: Omit<ProfileCard, "wallet"> | null;
  code: string | null;
  uses: number;
  maxUses: number;
  expiresAt: number;
}

/** GET /teams/:slug/manage */
export interface TeamManageView {
  invites: TeamInviteView[];
  invitesLeftToday: number;
  /** The members a captain can hand the team to: active members, never a wallet. */
  roster: TeamMemberView[];
}

// ---------- scoring (pure) ----------

export interface RoundTicket {
  /** Owner of the ticket. */
  wallet: string;
  picks: number;
  /** The wallet this ticket tails, or null for an original pick. */
  poster: string | null;
  /** Entry slot, so the earliest tailer of an outside poster is the one that counts. */
  slot: number;
}

export interface TeamRound {
  /** Mean of the counted member scores, 0..5. */
  score: number;
  /** Sum of the counted member scores. */
  sumTop: number;
  /** Counted slots: the roster size at the lock. */
  k: number;
  /** Members with at least one counting ticket. */
  played: number;
  /** False when the roster is smaller than TEAM_LIMITS.minRanked. */
  ranked: boolean;
  counted: { wallet: string; score: number }[];
}

/** Calls right on one ticket. */
export const ticketScore = (picks: number, resultMask: number): number => {
  let diff = (picks ^ resultMask) & ALL_LEGS_MASK;
  let wrong = 0;
  while (diff) {
    wrong += diff & 1;
    diff >>= 1;
  }
  return LEGS - wrong;
};

/**
 * One round of one team (ADR 0033). Each member's score is calls right on their best ticket
 * (a member who did not play scores 0). The team's score is the mean over the whole roster as it
 * stood at the lock (k = roster size). The roster is fixed before the result is known and nobody
 * is picked afterwards, so a big roster of random players averages out to the same score as a
 * small one: size gives no edge (picking the best five of N after the result would). A ticket that tails
 * a teammate counts for nothing, and when several members tail the same outside poster only the
 * earliest entry counts. A roster under 3 is not ranked.
 */
export function scoreTeam(
  roster: readonly string[],
  tickets: readonly RoundTicket[],
  resultMask: number,
): TeamRound {
  const members = [...new Set(roster)].sort();
  const set = new Set(members);
  const k = members.length;
  const own = tickets.filter(
    (t) => set.has(t.wallet) && !(t.poster && t.poster !== t.wallet && set.has(t.poster)),
  );
  // The earliest entry for each outside poster (ties: smaller wallet) is the one that counts.
  const first = new Map<string, RoundTicket>();
  for (const t of own) {
    if (!t.poster) continue;
    const f = first.get(t.poster);
    if (!f || t.slot < f.slot || (t.slot === f.slot && t.wallet < f.wallet)) first.set(t.poster, t);
  }
  const best = new Map<string, number>();
  for (const t of own) {
    if (t.poster && first.get(t.poster)?.wallet !== t.wallet) continue;
    const s = ticketScore(t.picks, resultMask);
    if (s > (best.get(t.wallet) ?? -1)) best.set(t.wallet, s);
  }
  const all = members
    .map((wallet) => ({ wallet, score: best.get(wallet) ?? 0 }))
    .sort((x, y) => y.score - x.score || (x.wallet < y.wallet ? -1 : 1));
  const counted = all;
  const sumTop = counted.reduce((n, m) => n + m.score, 0);
  return {
    score: k > 0 ? sumTop / k : 0,
    sumTop,
    k,
    played: best.size,
    ranked: members.length >= TEAM_LIMITS.minRanked,
    counted,
  };
}

/** A round score as whole thousandths, so matches compare exactly and draws are real draws. */
export const milli = (sumTop: number, k: number): number =>
  k > 0 ? Math.round((sumTop * 1000) / k) : 0;

/** The score boards sort by: Wilson lower bound of calls right over calls made (5 per counted slot). */
export function rankScore(sumTop: number, kSum: number): number {
  return wilsonLowerBound(sumTop, kSum * LEGS);
}

/** Who won a finished match, from the two totals in thousandths. */
export function matchWinner(a: number, b: number): "a" | "b" | "draw" {
  return a === b ? "draw" : a > b ? "a" : "b";
}
