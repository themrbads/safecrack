// Tournaments (roadmap 3.2): shared types, zod schemas, schedule templates and the entry-rule
// check. Scoring itself is in `tournament-scoring.ts` (one file the Worker and the ops script
// both run). Money is decided on chain; everything here is display data and rules (ADR 0020).
import { z } from "zod";
import { DEFAULT_RULES, type ScoringRules } from "./tournament-scoring";

export * from "./tournament-scoring";

export const TOURNAMENT_KINDS = [
  "daily",
  "weekly",
  "monthly",
  "season",
  "final",
  "community",
] as const;
export type TournamentKind = (typeof TOURNAMENT_KINDS)[number];

/** draft → open (sign-up) → live (window running) → scoring (window over) → paid. */
export const TOURNAMENT_STATUSES = [
  "draft",
  "open",
  "live",
  "scoring",
  "paid",
  "cancelled",
] as const;
export type TournamentStatus = (typeof TOURNAMENT_STATUSES)[number];

/** Lowercase letters, digits and dashes; also the leaderboard scope `tournament:<id>`. */
export const TOURNAMENT_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const tournamentId = z.string().regex(TOURNAMENT_ID_RE);

export const TOURNAMENT_LIMITS = {
  titleMax: 80,
  descriptionMax: 600,
  announcementMax: 280,
  /** Announcements per tournament a day (ADR 0020). */
  announcementsPerDay: 3,
  /** Notified per announcement page; more entrants need more pages. */
  notifyPage: 500,
  /** Entrants a prize tournament may have (the prize list stays under 100 leaves). */
  maxEntrants: 500,
  /** Most leaves in a prize tree. */
  maxPrizes: 100,
  /** Registrations a wallet may attempt a minute. */
  registerPerMinute: 10,
  /** Community tournaments running at once per community. */
  communityActive: 3,
  /** A community needs this many members and days before it may host one. */
  communityMinMembers: 5,
  communityMinAgeDays: 3,
  /** Standings page size. */
  pageSize: 50,
  /** A daily tournament is created this many seconds before it opens. */
  leadSecs: 2 * 24 * 3600,
} as const;

export const scoringRulesSchema = z.object({
  version: z.literal(1),
  pointsPerCall: z.number().int().min(0).max(10),
  perfectBonus: z.number().int().min(0).max(50),
  tails: z.enum(["count", "none"]),
  bestRounds: z.number().int().min(1).max(10_000).nullable(),
  minRounds: z.number().int().min(1).max(10_000),
});

/** Who may sign up. Every field is optional; all that are set must pass. */
export const entryRulesSchema = z.object({
  minLevel: z.number().int().min(1).max(100).optional(),
  /** Tickets bought in the whole game so far. */
  minTickets: z.number().int().min(1).max(100_000).optional(),
  /** Member of this community (id). */
  communityId: z
    .string()
    .regex(/^[a-z0-9_-]{1,64}$/)
    .optional(),
  inviteOnly: z.boolean().optional(),
  maxEntrants: z.number().int().min(2).max(TOURNAMENT_LIMITS.maxEntrants).optional(),
  /** Sign-up closes at this unix time (default: the end of the window's first quarter). */
  registerUntil: z.number().int().positive().optional(),
});
export type EntryRules = z.infer<typeof entryRulesSchema>;

/**
 * Cash prizes need a gate on who can enter. With open entry, 32 wallets (2^5 pick combinations)
 * can cover every combination in every round, which guarantees a perfect ticket each round and
 * the biggest share of any prize. So an open tournament stays points-only (standings, badges),
 * and a tournament with prizes must be invite-only, hosted by a community, or ask for level 3
 * and 20 tickets already played (ADR 0020 addendum: this raises the cost, it does not remove
 * the attack).
 */
export function entryGateForPrizes(e: EntryRules): boolean {
  return Boolean(
    e.inviteOnly || e.communityId || ((e.minLevel ?? 0) >= 3 && (e.minTickets ?? 0) >= 20),
  );
}

export const prizeSharesSchema = z
  .array(z.number().int().min(1).max(10_000))
  .max(TOURNAMENT_LIMITS.maxPrizes)
  .refine((a) => a.reduce((s, x) => s + x, 0) <= 10_000, "shares add up to over 100%");

/** Top-3 split 50 / 30 / 20 of the pot (basis points). */
export const DEFAULT_PRIZE_SHARES = [5000, 3000, 2000];

/** What a player sees of a tournament, in lists and on its page. */
export interface TournamentView {
  id: string;
  kind: TournamentKind;
  title: string;
  description: string;
  status: TournamentStatus;
  /** Unix seconds. */
  startsAt: number;
  endsAt: number;
  registerUntil: number;
  entrants: number;
  maxEntrants: number | null;
  rules: ScoringRules;
  entry: EntryRules;
  /** Hex sha256 the program stores as `rules_hash`; null until the escrow exists. */
  rulesHash: string | null;
  /** Play-USDC base units as a string (u64). "0" = points only, no cash prize. */
  prizeTotal: string;
  prizeShares: number[];
  /** The on-chain escrow, once created. */
  chain: {
    address: string;
    funded: string;
    root: string | null;
    claimDeadline: number;
    claims: number;
    reclaimed: boolean;
  } | null;
  /** Series (qualifiers and the final) this belongs to. */
  seriesId: string | null;
  /** Hosting community (id), when the organizer is one. */
  communityId: string | null;
  /** Pool address when the tournament has its own vault, else null (the classic vault). */
  pool: string | null;
  /** Hidden players excluded; refreshed by the job. */
  updatedAt: number | null;
  /** Round window the next job tick will score. */
  nextRoundAt: number | null;
}

/** Why the viewer can or can't register, one line per rule (shown before they try). */
export interface RuleCheck {
  rule: "level" | "tickets" | "community" | "invite" | "full" | "closed" | "sanctions" | "signin";
  ok: boolean;
  /** "You need level 3", never an internal reason for a blocked or sanctioned wallet. */
  text: string;
}

export interface TournamentYou {
  signedIn: boolean;
  registered: boolean;
  canRegister: boolean;
  checks: RuleCheck[];
}

/** A person on a list: the profile card alone, never a wallet beside it. */
export interface PersonCard {
  handle: string | null;
  displayName: string | null;
  avatar: string;
  href: string | null;
  /** "Hidden player" when the owner hides from boards. */
  hidden: boolean;
  /** Wallet only when its owner shows it (and the card is theirs). */
  wallet: string | null;
}

export interface StandingRow {
  rank: number;
  person: PersonCard;
  points: number;
  rounds: number;
  perfect: number;
  qualified: boolean;
  /** The viewer's own row. */
  you: boolean;
  /** A friend of the viewer (following). */
  friend: boolean;
}

export interface StandingsPage {
  tournamentId: string;
  updatedAt: number | null;
  rows: StandingRow[];
  /** The viewer's row, pinned when it isn't on this page. */
  me: StandingRow | null;
  next: string | null;
  total: number;
}

export interface PrizeRow {
  rank: number;
  person: PersonCard;
  /** Base units as a string. null for a player who hides their profile: the amount plus the public
   *  leaf hashes would let anyone test a guessed wallet against the row. */
  amount: string | null;
  claimed: boolean;
  you: boolean;
}

export interface PrizesView {
  tournamentId: string;
  status: TournamentStatus;
  /** Hex Merkle root as posted on chain, null before. */
  root: string | null;
  rootSig: string | null;
  claimDeadline: number | null;
  total: string;
  rows: PrizeRow[];
  /** Leaf hashes in tree order (hex), without the leaves of players who hide their profile. */
  leaves: string[];
  /** True when `leaves` is the whole tree, so anyone can rebuild the root from it. */
  leavesComplete: boolean;
  /** Whether the posted root equals the root the script published. */
  rootMatches: boolean | null;
  /** The viewer's own claim: the amount and proof their wallet signs with. */
  mine: { amount: string; proof: string[]; index: number; claimed: boolean } | null;
}

export const registerBodySchema = z.object({});

export const createCommunityTournamentSchema = z.object({
  title: z.string().trim().min(3).max(TOURNAMENT_LIMITS.titleMax),
  description: z.string().trim().max(TOURNAMENT_LIMITS.descriptionMax).default(""),
  startsAt: z.number().int().positive(),
  endsAt: z.number().int().positive(),
  entry: entryRulesSchema.default({}),
  rules: scoringRulesSchema.optional(),
});
export type CreateCommunityTournament = z.infer<typeof createCommunityTournamentSchema>;

export const announceBodySchema = z.object({
  text: z.string().trim().min(1).max(TOURNAMENT_LIMITS.announcementMax),
});

// ---------- schedule templates (F3.2.01 to F3.2.04) ----------

const DAY = 86_400;
const WEEK = 7 * DAY;

export interface TournamentWindow {
  id: string;
  kind: TournamentKind;
  title: string;
  start: number;
  end: number;
}

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (ts: number) => {
  const d = new Date(ts * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
const startOfDay = (ts: number) => ts - (((ts % DAY) + DAY) % DAY);
/** Monday 00:00 UTC on or before `ts` (1970-01-01 was a Thursday). */
const startOfWeek = (ts: number) => {
  const d = startOfDay(ts);
  const dow = (Math.floor(d / DAY) + 3) % 7; // 0 = Monday
  return d - dow * DAY;
};
const startOfMonth = (ts: number) => {
  const d = new Date(ts * 1000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
};
const addMonths = (ts: number, n: number) => {
  const d = new Date(ts * 1000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1) / 1000;
};

/** Weeks in a season (about two months). */
export const SEASON_WEEKS = 8;
/** Seasons start on the first Monday of Jan, Mar, May, Jul, Sep or Nov. */
export const SEASON_START_MONTHS = [0, 2, 4, 6, 8, 10];

/** The window of `kind` that contains (or, with `after`, comes next after) `ts`. */
export function windowAt(
  kind: "daily" | "weekly" | "monthly" | "season",
  ts: number,
): TournamentWindow {
  if (kind === "daily") {
    const start = startOfDay(ts);
    return {
      id: `daily-${ymd(start)}`,
      kind,
      title: `Daily ${ymd(start)}`,
      start,
      end: start + DAY,
    };
  }
  if (kind === "weekly") {
    const start = startOfWeek(ts);
    return {
      id: `weekly-${ymd(start)}`,
      kind,
      title: `Weekly from ${ymd(start)}`,
      start,
      end: start + WEEK,
    };
  }
  if (kind === "monthly") {
    const start = startOfMonth(ts);
    const d = new Date(start * 1000);
    const label = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
    return {
      id: `monthly-${label}`,
      kind,
      title: `Monthly championship ${label}`,
      start,
      end: addMonths(start, 1),
    };
  }
  // season: the latest season start on or before ts
  const startsOf = (y: number) =>
    SEASON_START_MONTHS.map((m) => {
      const first = Date.UTC(y, m, 1) / 1000;
      const mon = startOfWeek(first);
      return mon < first ? mon + WEEK : mon; // first Monday on or after the 1st
    });
  let year = new Date(ts * 1000).getUTCFullYear();
  let starts = startsOf(year).filter((s) => s <= ts);
  if (!starts.length) {
    year -= 1;
    starts = startsOf(year).filter((s) => s <= ts);
  }
  const start = starts[starts.length - 1] ?? startOfWeek(ts);
  const n = startsOf(year).indexOf(start) + 1;
  return {
    id: `season-${year}-s${n}`,
    kind,
    title: `Season ${n}, ${year}`,
    start,
    end: start + SEASON_WEEKS * WEEK,
  };
}

/** The window that follows `w`, so the job can create it ahead of time. */
export function nextWindow(w: TournamentWindow): TournamentWindow {
  return windowAt(w.kind as "daily" | "weekly" | "monthly" | "season", w.end);
}

/** Default rules per kind: bigger tournaments need more rounds (every round counts, `bestRounds` null). */
export function rulesFor(kind: TournamentKind): ScoringRules {
  switch (kind) {
    case "weekly":
      return { ...DEFAULT_RULES, minRounds: 5 };
    case "monthly":
      return { ...DEFAULT_RULES, minRounds: 10 };
    case "season":
      return { ...DEFAULT_RULES, minRounds: 20 };
    default:
      return { ...DEFAULT_RULES, minRounds: kind === "daily" ? 3 : 1 };
  }
}

// ---------- entry rules ----------

export interface PlayerFacts {
  signedIn: boolean;
  level: number;
  tickets: number;
  inCommunity: boolean;
  invited: boolean;
  sanctioned: boolean;
}

/**
 * One check per rule that applies, in the order the page lists them. `now` and `entrants` are
 * passed in so the same function runs in the Worker (on register) and in tests.
 */
export function checkEntry(
  t: Pick<TournamentView, "status" | "entry" | "startsAt" | "endsAt" | "registerUntil">,
  entrants: number,
  p: PlayerFacts,
  now: number,
): RuleCheck[] {
  const checks: RuleCheck[] = [];
  const open = t.status === "open" || t.status === "live";
  checks.push({
    rule: "closed",
    ok: open && now < t.registerUntil && now < t.endsAt,
    text:
      t.status === "draft"
        ? "Sign-up has not opened yet"
        : t.status === "scoring" ||
            t.status === "paid" ||
            t.status === "cancelled" ||
            now >= t.endsAt
          ? "This tournament is over"
          : now >= t.registerUntil
            ? "Sign-up has closed"
            : "Sign-up is open",
  });
  checks.push({
    rule: "signin",
    ok: p.signedIn,
    text: p.signedIn ? "You are signed in" : "Sign in with your wallet",
  });
  if (t.entry.minLevel)
    checks.push({
      rule: "level",
      ok: p.level >= t.entry.minLevel,
      text:
        p.level >= t.entry.minLevel
          ? `Level ${t.entry.minLevel} or higher`
          : `You need level ${t.entry.minLevel}`,
    });
  if (t.entry.minTickets)
    checks.push({
      rule: "tickets",
      ok: p.tickets >= t.entry.minTickets,
      text:
        p.tickets >= t.entry.minTickets
          ? `${t.entry.minTickets} tickets played`
          : `You need ${t.entry.minTickets - p.tickets} more ticket${t.entry.minTickets - p.tickets === 1 ? "" : "s"}`,
    });
  if (t.entry.communityId)
    checks.push({
      rule: "community",
      ok: p.inCommunity,
      text: p.inCommunity ? "You are in the community" : "Join the hosting community first",
    });
  if (t.entry.inviteOnly)
    checks.push({
      rule: "invite",
      ok: p.invited,
      text: p.invited ? "You are invited" : "Invite only",
    });
  if (t.entry.maxEntrants)
    checks.push({
      rule: "full",
      ok: entrants < t.entry.maxEntrants,
      text:
        entrants < t.entry.maxEntrants
          ? `${t.entry.maxEntrants - entrants} places left`
          : "The vault is full",
    });
  // A sanctioned wallet only learns the generic line, never why.
  if (p.sanctioned)
    checks.push({ rule: "sanctions", ok: false, text: "You can't join this tournament" });
  return checks;
}

/** Default end of sign-up: the first quarter of the window, at least an hour. */
export const defaultRegisterUntil = (start: number, end: number) =>
  start + Math.max(3600, Math.floor((end - start) / 4));
