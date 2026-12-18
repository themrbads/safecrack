import { z } from "zod";
import { FEED_ASSETS, legAsset } from "./stats";

/**
 * Community challenges (workstream: spectator-events, ADR 0025, roadmap Part 5.5). Communities
 * compete over a window with their members' calls. No money moves.
 */

export const CHALLENGE_KINDS = [
  "camp",
  "versus",
  "weekly",
  "five_vault",
  "tournament",
  "new_members",
] as const;
export type ChallengeKind = (typeof CHALLENGE_KINDS)[number];

export const CHALLENGE_STATUSES = ["draft", "invited", "live", "final", "cancelled"] as const;
export type ChallengeStatus = (typeof CHALLENGE_STATUSES)[number];

export const CHALLENGE_LIMITS = {
  titleMax: 60,
  durationDaysMin: 1,
  durationDaysMax: 30,
  /** A challenge may start at most this far ahead. */
  startAheadDays: 7,
  /** An invitation not answered in this long is gone. */
  inviteTtlSecs: 3 * 86_400,
  /** Creations per community per UTC day, and live challenges at once. */
  createsPerDay: 2,
  liveMax: 3,
  /** Side scoring (see scoreChallenge). */
  topN: 10,
  sideMinQualifying: 5,
  tieMargin: 0.005,
  /** Tickets read per job page. */
  pageSize: 100,
} as const;

/** What a preset needs: the rules the app shows as a plain list (F5.5.09). */
export interface ChallengeRules {
  kind: ChallengeKind;
  /** Rounds a player needs before they count. */
  minRounds: number;
  /** Rounds counted per player at most (five_vault stops at 5); null = no cap. */
  maxRounds: number | null;
  /** Two sides (camp, versus) or one ladder. */
  sides: 1 | 2;
  /** Which calls count: every call, or only the camp's asset. */
  scope: "all" | "camp_asset";
  /** Plain-words rule list, shown on the challenge page. */
  lines: string[];
  /** The preset is ready to create (`tournament` waits for the tournaments workstream). */
  available: boolean;
}

export const CHALLENGE_PRESETS: Record<ChallengeKind, ChallengeRules> = {
  camp: {
    kind: "camp",
    minRounds: 3,
    maxRounds: null,
    sides: 2,
    scope: "camp_asset",
    available: true,
    lines: [
      "Pick a camp once when you join: SOL or BTC. You can't switch.",
      "Only your calls on your camp's asset count.",
      "A camp is scored by the average of its best 10 players, so a bigger camp doesn't win by size.",
      "You need at least 3 vaults to count. A camp needs 5 players with 3 vaults to be ranked.",
    ],
  },
  versus: {
    kind: "versus",
    minRounds: 3,
    maxRounds: null,
    sides: 2,
    scope: "all",
    available: true,
    lines: [
      "Two communities, one window. Members of each community join their own side.",
      "A side is scored by the average of its best 10 players' calls right.",
      "You need at least 3 vaults to count. A side needs 5 players with 3 vaults to be ranked.",
      "Only your first ticket in each vault counts.",
    ],
  },
  weekly: {
    kind: "weekly",
    minRounds: 3,
    maxRounds: null,
    sides: 1,
    scope: "all",
    available: true,
    lines: [
      "Open to every member for 7 days.",
      "Players are ranked by the share of their calls right.",
      "You need at least 3 vaults to be ranked. Only your first ticket in each vault counts.",
    ],
  },
  five_vault: {
    kind: "five_vault",
    minRounds: 5,
    maxRounds: 5,
    sides: 1,
    scope: "all",
    available: true,
    lines: [
      "Your first five vaults in the window are your entry.",
      "Players are ranked by the share of their calls right over those five vaults.",
      "You count after you have played all five.",
    ],
  },
  tournament: {
    kind: "tournament",
    minRounds: 3,
    maxRounds: null,
    sides: 1,
    scope: "all",
    available: false,
    lines: ["A community tournament. Coming with tournaments."],
  },
  new_members: {
    kind: "new_members",
    minRounds: 1,
    maxRounds: 1,
    sides: 1,
    scope: "all",
    available: true,
    lines: [
      "Counts members who joined the community during the window and played their first ticket.",
      "Each new member counts once.",
      "The score is the number of new members who played.",
    ],
  },
};

// ---------------------------------------------------------------- scoring

/** One participant's tally for a side. The wallet stays on the server: no field names it. */
export interface Tally {
  /** Stable key used only to break ties deterministically (never shown). */
  key: string;
  /** Rounds counted (first ticket per vault). */
  rounds: number;
  correct: number;
  calls: number;
}

export interface SideInput {
  side: string;
  /** Tallies of this side's participants, any order; may be pre-trimmed to the best by rate. */
  tallies: readonly Tally[];
  /** Participants who joined this side (for display); defaults to tallies.length. */
  joined?: number;
  /** How many qualify (3 rounds); defaults to the qualifying tallies passed in. */
  qualifying?: number;
}

export interface SideScore {
  side: string;
  /** Mean rate of the top N qualifying participants, 0 to 1; null when unranked. */
  score: number | null;
  qualifying: number;
  joined: number;
  ranked: boolean;
  rank: number | null;
}

export interface ChallengeScore {
  sides: SideScore[];
  /** Winning side, or null (no ranked side, or a declared tie). */
  winner: string | null;
  tie: boolean;
}

export const rate = (t: Pick<Tally, "correct" | "calls">): number =>
  t.calls > 0 ? t.correct / t.calls : 0;

/**
 * Size-fair score of each side (ADR 0025). A participant qualifies with `minRounds` rounds. A
 * side is the mean rate of its top 10 qualifying participants and is unranked with fewer than
 * 5 qualifying. A gap under `tieMargin` is a tie, broken by more qualifying participants, then
 * more rounds, else a declared tie. Pure: same input, same answer.
 */
export function scoreChallenge(
  rules: Pick<ChallengeRules, "minRounds">,
  sides: readonly SideInput[],
): ChallengeScore {
  const scored = sides.map((s) => {
    const q = s.tallies
      .filter((t) => t.rounds >= rules.minRounds && t.calls > 0)
      .sort((a, b) => rate(b) - rate(a) || b.rounds - a.rounds || (a.key < b.key ? -1 : 1));
    const qualifying = s.qualifying ?? q.length;
    const top = q.slice(0, CHALLENGE_LIMITS.topN);
    const ranked = qualifying >= CHALLENGE_LIMITS.sideMinQualifying && top.length > 0;
    const score = ranked ? top.reduce((sum, t) => sum + rate(t), 0) / top.length : null;
    const rounds = top.reduce((sum, t) => sum + t.rounds, 0);
    return {
      side: s.side,
      score,
      qualifying,
      joined: s.joined ?? s.tallies.length,
      ranked,
      rounds,
    };
  });
  const order = scored
    .filter((s) => s.ranked)
    .sort(
      (a, b) =>
        (b.score as number) - (a.score as number) ||
        b.qualifying - a.qualifying ||
        b.rounds - a.rounds,
    );
  const best = order[0];
  const second = order[1];
  let tie = false;
  let winner: string | null = best?.side ?? null;
  if (
    best &&
    second &&
    Math.abs((best.score as number) - (second.score as number)) < CHALLENGE_LIMITS.tieMargin
  ) {
    // Inside the margin: more qualifying participants, then more rounds; else a declared tie.
    if (best.qualifying !== second.qualifying)
      winner = best.qualifying > second.qualifying ? best.side : second.side;
    else if (best.rounds !== second.rounds)
      winner = best.rounds > second.rounds ? best.side : second.side;
    else {
      winner = null;
      tie = true;
    }
  }
  const rankOf = new Map(order.map((s, i) => [s.side, i + 1]));
  if (winner && winner !== best?.side) {
    rankOf.set(winner, 1);
    if (best) rankOf.set(best.side, 2);
  }
  return {
    sides: scored.map(({ rounds: _r, ...s }) => ({ ...s, rank: rankOf.get(s.side) ?? null })),
    winner,
    tie,
  };
}

/**
 * Calls right and counted for one ticket. `scope` camp_asset counts only legs about `camp`
 * (a leg's asset is its first feed; "SOL beats BTC" belongs to neither camp). Legs switched off
 * (`off` bit set in `offMask`) never count.
 */
export function ticketTally(
  picks: number,
  resultMask: number,
  legs: readonly { kind: number; a: number; b?: number }[],
  offMask: number,
  camp: (typeof FEED_ASSETS)[number] | null,
): { correct: number; calls: number } {
  let correct = 0;
  let calls = 0;
  legs.forEach((leg, i) => {
    if ((offMask >> i) & 1) return;
    if (camp && legAsset(leg) !== camp) return;
    calls++;
    if (((picks >> i) & 1) === ((resultMask >> i) & 1)) correct++;
  });
  return { correct, calls };
}

// ---------------------------------------------------------------- API shapes

const communityId = z.string().regex(/^[a-z0-9_-]{1,64}$/);

export const createChallengeBody = z.object({
  kind: z.enum(CHALLENGE_KINDS),
  /** The community running it. */
  community: communityId,
  title: z.string().trim().min(3).max(CHALLENGE_LIMITS.titleMax),
  /** Days the window lasts (weekly is always 7, five_vault 7 by default). */
  days: z
    .number()
    .int()
    .min(CHALLENGE_LIMITS.durationDaysMin)
    .max(CHALLENGE_LIMITS.durationDaysMax),
  /** Unix seconds; omitted = now. */
  startsAt: z.number().int().optional(),
  /** versus only: the community invited to the other side. */
  opponent: communityId.optional(),
});
export type CreateChallengeBody = z.infer<typeof createChallengeBody>;

export const joinChallengeBody = z.object({
  /** camp only: "SOL" or "BTC". For versus the side is your community's. */
  camp: z.enum(FEED_ASSETS).optional(),
  /** Which of your communities you play for (versus). */
  community: communityId.optional(),
});
export type JoinChallengeBody = z.infer<typeof joinChallengeBody>;

/** A person in a standings list: a profile card only (never a wallet next to it). */
export interface ChallengePerson {
  name: string;
  handle: string | null;
  avatar: string;
  href: string | null;
  hidden: boolean;
  /** Share of calls right, 0 to 100, and rounds counted. */
  pct: number;
  rounds: number;
}

export interface ChallengeSideView {
  side: string;
  /** "SOL" / "BTC" for camps, the community name for versus, null for one ladder. */
  label: string;
  community: { id: string; slug: string; name: string } | null;
  /** accepted | invited | declined | expired */
  invite: "accepted" | "invited" | "declined" | "expired";
  score: number | null;
  /** 0 to 100, one decimal at most. */
  scorePct: number | null;
  joined: number;
  qualifying: number;
  ranked: boolean;
  rank: number | null;
  top: ChallengePerson[];
}

export interface ChallengeView {
  id: string;
  kind: ChallengeKind;
  title: string;
  status: ChallengeStatus;
  startsAt: number;
  endsAt: number;
  rules: string[];
  minRounds: number;
  sides: ChallengeSideView[];
  winner: string | null;
  tie: boolean;
  /** Set for a signed-in viewer. */
  you: { joined: boolean; side: string | null; canJoin: boolean; canManage: boolean } | null;
  host: { id: string; slug: string; name: string };
  updatedAt: number;
}

/** A row in a list: a community's challenges, an invitation inbox, a profile section. */
export interface ChallengeSummary {
  id: string;
  kind: ChallengeKind;
  title: string;
  status: ChallengeStatus;
  startsAt: number;
  endsAt: number;
  host: { id: string; slug: string; name: string };
  /** Name of each side, its score (0 to 100) and place. */
  sides: {
    side: string;
    label: string;
    scorePct: number | null;
    rank: number | null;
    joined: number;
  }[];
  winner: string | null;
  tie: boolean;
  /** Invitations only: when it expires, and the community it is for. */
  expiresAt?: number;
  forCommunity?: { id: string; slug: string; name: string };
}
