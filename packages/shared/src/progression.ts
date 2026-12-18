/**
 * Progression (workstream: progression): XP rules, the level curve, achievements and quests as
 * typed data, so the Worker, the app and the docs share one list. Everything here is derived
 * from chain data (tickets in settled rounds) and is display only: XP and badges never change
 * who gets paid. Decisions: docs/adr/0009-streaks-and-xp-rules.md.
 *
 * Changing any number below changes everyone's XP: bump RULES_VERSION in the same change, and
 * the evaluator recomputes every wallet from its history (old ledger rows are rewritten).
 */
import { dayKey, weekKey } from "./stats";

export const RULES_VERSION = 1;

/** XP amounts (rules v1). */
export const XP = {
  /** Each ticket entered in a round that settled (voided rounds give nothing). */
  ticket: 10,
  /** Each correct call on a ticket. */
  correctCall: 5,
  /** All five calls right: the vault cracked. On top of the five correct calls. */
  perfect: 100,
  /** Only the first this-many tickets in a UTC day earn ticket XP (anti-farming). */
  ticketsPerDayCap: 20,
  /** A winning-streak step: per round once the streak is 2+, times min(streak, 5). */
  winStreakStep: 10,
  /** A participation-streak step: per new day once the streak is 2+, times min(streak, 7). */
  dayStreakStep: 5,
  /** Achievement XP by tier. */
  tier: { bronze: 50, silver: 150, gold: 400 },
} as const;

// ---------- level curve ----------
// Total XP to reach level L is 100 × (L − 1)², so each level costs 200 more than the one
// before (100, 300, 500, …). Closed form both ways, monotonic, no table to keep in sync.
export const LEVEL_BASE = 100;
export const MAX_LEVEL = 100;

/** Total XP needed to reach `level` (level 1 needs 0). */
export function xpForLevel(level: number): number {
  const l = Math.max(1, Math.min(MAX_LEVEL, Math.floor(level)));
  return LEVEL_BASE * (l - 1) ** 2;
}

/** Level for a total XP. */
export function levelForXp(xp: number): number {
  if (!(xp > 0)) return 1;
  let l = Math.floor(1 + Math.sqrt(xp / LEVEL_BASE));
  // Guard against floating point at exact boundaries.
  while (l > 1 && xpForLevel(l) > xp) l--;
  while (l < MAX_LEVEL && xpForLevel(l + 1) <= xp) l++;
  return Math.min(MAX_LEVEL, l);
}

export interface LevelProgress {
  level: number;
  xp: number;
  /** XP at the start of this level and at the next one (null at the cap). */
  floor: number;
  next: number | null;
  /** 0..1 through the current level. */
  fraction: number;
}

export function levelProgress(xp: number): LevelProgress {
  const level = levelForXp(xp);
  const floor = xpForLevel(level);
  const next = level >= MAX_LEVEL ? null : xpForLevel(level + 1);
  const fraction = next === null ? 1 : Math.min(1, Math.max(0, (xp - floor) / (next - floor)));
  return { level, xp, floor, next, fraction };
}

// ---------- time keys (UTC) ----------
// Day and week buckets come from stats.ts (profiles-stats), so every screen agrees on them.
export const DAY_SECS = 86_400;

/** `d-2026-12-04`: a daily quest period. */
export const dailyKey = (secs: number) => `d-${dayKey(secs)}`;
/** `w-2026-11-30`: a weekly quest period, named by its Monday. */
export const weeklyKey = (secs: number) => `w-${weekKey(secs)}`;
export const seasonKey = (seasonId: string) => `s-${seasonId}`;

/** Start and end (exclusive) unix seconds of a `d-` or `w-` period key. */
export function periodBounds(key: string): { start: number; end: number } | null {
  const m = /^([dw])-(\d{4}-\d{2}-\d{2})$/.exec(key);
  if (!m) return null;
  const start = Date.parse(`${m[2]}T00:00:00Z`) / 1000;
  if (!Number.isFinite(start)) return null;
  if (m[1] === "w" && weekKey(start) !== m[2]) return null; // not a Monday
  return { start, end: start + (m[1] === "d" ? DAY_SECS : 7 * DAY_SECS) };
}

// ---------- achievements ----------
export type Tier = "bronze" | "silver" | "gold";
export type Asset = "SOL" | "BTC";

export type AchievementRule =
  | { kind: "winStreak"; n: number }
  | { kind: "dayStreak"; n: number }
  | { kind: "accuracy"; pct: number; minCalls: number }
  | { kind: "assetAccuracy"; asset: Asset; pct: number; minCalls: number }
  | { kind: "rounds"; n: number }
  | { kind: "perfect"; n: number }
  | { kind: "personalBestDay"; minPrevious: number }
  | { kind: "seasonRounds"; n: number }
  | { kind: "seasonAccuracy"; pct: number; minCalls: number };

export type AchievementGroup =
  | "winning-streak"
  | "participation-streak"
  | "accuracy"
  | "sol-mastery"
  | "btc-mastery"
  | "vaults"
  | "perfect"
  | "records"
  | "seasonal";

export interface AchievementDef {
  id: string;
  name: string;
  description: string;
  tier: Tier;
  group: AchievementGroup;
  rule: AchievementRule;
  /** Seasonal achievements exist once per season; the earned id is `${id}@${seasonId}`. */
  seasonal?: boolean;
}

const ladder = (
  group: AchievementGroup,
  make: (n: number, tier: Tier, i: number) => Omit<AchievementDef, "group" | "tier">,
  steps: number[],
): AchievementDef[] =>
  (["bronze", "silver", "gold"] as const).map((tier, i) => ({
    ...make(steps[i] as number, tier, i),
    group,
    tier,
  }));

const MASTERY = [55, 60, 65];
const masteryName = ["apprentice", "adept", "master"];

export const ACHIEVEMENTS: readonly AchievementDef[] = [
  ...ladder(
    "winning-streak",
    (n) => ({
      id: `win-streak-${n}`,
      name: `${n} good rounds in a row`,
      description: `Get a majority of the calls right (3 of 5 or better) in ${n} rounds you play in a row.`,
      rule: { kind: "winStreak", n },
    }),
    [3, 5, 10],
  ),
  ...ladder(
    "participation-streak",
    (n) => ({
      id: `day-streak-${n}`,
      name: `${n}-day habit`,
      description: `Play at least one vault on ${n} UTC days in a row (a weekly freeze covers one missed day).`,
      rule: { kind: "dayStreak", n },
    }),
    [3, 7, 30],
  ),
  ...ladder(
    "accuracy",
    (pct) => ({
      id: `accuracy-${pct}`,
      name: `${pct}% caller`,
      description: `Reach ${pct}% correct calls after at least 50 calls.`,
      rule: { kind: "accuracy", pct, minCalls: 50 },
    }),
    MASTERY,
  ),
  ...(["SOL", "BTC"] as const).flatMap((asset) =>
    ladder(
      asset === "SOL" ? "sol-mastery" : "btc-mastery",
      (pct, _t, i) => ({
        id: `${asset.toLowerCase()}-mastery-${i + 1}`,
        name: `${asset} ${masteryName[i]}`,
        description: `${pct}% correct on ${asset} calls after at least 100 ${asset} calls.`,
        rule: { kind: "assetAccuracy", asset, pct, minCalls: 100 },
      }),
      MASTERY,
    ),
  ),
  ...ladder(
    "vaults",
    (n) => ({
      id: `vaults-${n}`,
      name: `${n.toLocaleString("en-US")} vaults`,
      description: `Play ${n.toLocaleString("en-US")} vaults that settled.`,
      rule: { kind: "rounds", n },
    }),
    [10, 100, 1000],
  ),
  {
    id: "perfect-1",
    name: "Safecracker",
    description: "Get all five calls right on one ticket.",
    tier: "gold",
    group: "perfect",
    rule: { kind: "perfect", n: 1 },
  },
  {
    id: "personal-best-day",
    name: "New personal best",
    description:
      "Beat your best day (at least 5 correct calls) with more correct calls in one UTC day.",
    tier: "silver",
    group: "records",
    rule: { kind: "personalBestDay", minPrevious: 5 },
  },
  {
    id: "season-regular",
    name: "Season regular",
    description: "Play 50 vaults during the season.",
    tier: "silver",
    group: "seasonal",
    seasonal: true,
    rule: { kind: "seasonRounds", n: 50 },
  },
  {
    id: "season-sharp",
    name: "Season sharp",
    description: "60% correct calls over at least 100 calls during the season.",
    tier: "gold",
    group: "seasonal",
    seasonal: true,
    rule: { kind: "seasonAccuracy", pct: 60, minCalls: 100 },
  },
];

export const achievementById = (id: string): AchievementDef | undefined =>
  ACHIEVEMENTS.find((a) => a.id === id.split("@")[0]);

// ---------- quests (daily and weekly challenges) ----------
/** The eight challenge kinds of roadmap 3.3. */
export type QuestKind =
  | "run" // get N calls right in a row (3.3.01)
  | "play" // participate in N vaults (3.3.02)
  | "beatAccuracy" // improve on last week's accuracy (3.3.03)
  | "rounds" // complete N rounds (3.3.04)
  | "special" // participate in a special vault (3.3.05)
  | "beatBest" // beat your previous performance (3.3.06)
  | "community" // community challenge, event-driven (3.3.07)
  | "tournament"; // complete a tournament, event-driven (3.3.08)

export type QuestPeriod = "daily" | "weekly";

/** What a quest counts, in its period. */
export type QuestMeasure =
  | "rounds" // vaults played
  | "days" // different UTC days played
  | "run" // longest run of correct calls in a row
  | "beatBest" // more correct calls than the last day you played
  | "beatAccuracy" // better accuracy than last week
  | "special" // special-mode vaults played
  | "events"; // external events (communities, tournaments)

export interface QuestDef {
  id: string;
  kind: QuestKind;
  measure: QuestMeasure;
  period: QuestPeriod;
  name: string;
  description: string;
  target: number;
  xp: number;
  /**
   * First day (YYYY-MM-DD, UTC) this quest can appear in a set, or null while what it needs
   * doesn't exist yet (special vaults, communities, tournaments): those show as "coming soon".
   * Never move a past `since`: sets for past dates would change.
   */
  since: string | null;
}

/** Minimum calls in each week before "beat last week's accuracy" counts. */
export const ACCURACY_MIN_CALLS = 10;

// A Monday, so the launch week has a weekly set too.
const LAUNCH = "2026-11-30";

export const QUESTS: readonly QuestDef[] = [
  {
    id: "run-5",
    measure: "run",
    kind: "run",
    period: "daily",
    name: "Five in a row",
    description: "Get 5 calls right in a row today.",
    target: 5,
    xp: 75,
    since: LAUNCH,
  },
  {
    id: "play-3",
    measure: "rounds",
    kind: "play",
    period: "daily",
    name: "Three vaults",
    description: "Play 3 vaults today.",
    target: 3,
    xp: 50,
    since: LAUNCH,
  },
  {
    id: "rounds-6",
    measure: "rounds",
    kind: "rounds",
    period: "daily",
    name: "Six rounds",
    description: "Complete 6 rounds today.",
    target: 6,
    xp: 75,
    since: LAUNCH,
  },
  {
    id: "beat-best",
    measure: "beatBest",
    kind: "beatBest",
    period: "daily",
    name: "Beat your last day",
    description: "Get more calls right today than on the last day you played.",
    target: 1,
    xp: 75,
    since: LAUNCH,
  },
  {
    id: "special-1",
    measure: "special",
    kind: "special",
    period: "daily",
    name: "Something different",
    description: "Play a special vault today.",
    target: 1,
    xp: 50,
    since: null,
  },
  {
    id: "run-10",
    measure: "run",
    kind: "run",
    period: "weekly",
    name: "Ten in a row",
    description: "Get 10 calls right in a row this week.",
    target: 10,
    xp: 250,
    since: LAUNCH,
  },
  {
    id: "rounds-25",
    measure: "rounds",
    kind: "rounds",
    period: "weekly",
    name: "Twenty-five rounds",
    description: "Complete 25 rounds this week.",
    target: 25,
    xp: 200,
    since: LAUNCH,
  },
  {
    id: "beat-accuracy",
    measure: "beatAccuracy",
    kind: "beatAccuracy",
    period: "weekly",
    name: "Sharper than last week",
    description: "Finish with better accuracy than last week (10+ calls in each).",
    target: 1,
    xp: 250,
    since: LAUNCH,
  },
  {
    id: "play-days-4",
    measure: "days",
    kind: "play",
    period: "weekly",
    name: "Four days",
    description: "Play on 4 different days this week.",
    target: 4,
    xp: 150,
    since: LAUNCH,
  },
  {
    id: "community-1",
    measure: "events",
    kind: "community",
    period: "weekly",
    name: "Community challenge",
    description: "Take part in a community challenge.",
    target: 1,
    xp: 200,
    since: null,
  },
  {
    id: "tournament-1",
    measure: "events",
    kind: "tournament",
    period: "weekly",
    name: "Tournament finisher",
    description: "Complete a tournament.",
    target: 1,
    xp: 300,
    since: null,
  },
];

export const questById = (id: string) => QUESTS.find((q) => q.id === id);
export const QUESTS_PER_SET = 3;

/** FNV-1a 32-bit: a small stable hash so a date always picks the same quests. */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * The quests of a period (`d-YYYY-MM-DD` or `w-YYYY-MM-DD`): 3 picked from the date alone, so
 * nothing has to be stored or generated at midnight. Only quests available on that date.
 */
export function questSet(periodKey: string): QuestDef[] {
  const bounds = periodBounds(periodKey);
  if (!bounds) return [];
  const period: QuestPeriod = periodKey.startsWith("d-") ? "daily" : "weekly";
  const date = periodKey.slice(2);
  const pool = QUESTS.filter((q) => q.period === period && q.since !== null && q.since <= date);
  // Seeded Fisher–Yates with a xorshift stream from the key's hash.
  let s = fnv1a(`safecrack:${periodKey}`) || 1;
  const next = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s;
  };
  const out = [...pool];
  for (let i = out.length - 1; i > 0; i--) {
    const j = next() % (i + 1);
    [out[i], out[j]] = [out[j] as QuestDef, out[i] as QuestDef];
  }
  return out.slice(0, QUESTS_PER_SET);
}

/** Quests that wait on features other workstreams build (shown as "coming soon"). */
export const comingSoonQuests = () => QUESTS.filter((q) => q.since === null);

export type QuestState = "locked" | "active" | "done" | "claimed" | "expired";

/** Instance id used by the API: `<wallet>_<periodKey>_<questId>`. */
export const questInstanceId = (wallet: string, periodKey: string, questId: string) =>
  `${wallet}_${periodKey}_${questId}`;

export function parseQuestInstanceId(
  id: string,
): { wallet: string; periodKey: string; questId: string } | null {
  const m = /^([1-9A-HJ-NP-Za-km-z]{32,44})_([dw]-\d{4}-\d{2}-\d{2})_([a-z0-9-]{1,40})$/.exec(id);
  if (!m) return null;
  return { wallet: m[1] as string, periodKey: m[2] as string, questId: m[3] as string };
}

// ---------- API shapes (what the app reads) ----------
export interface StreakView {
  /** Consecutive played rounds with a majority of calls right. */
  win: { current: number; best: number };
  /** Consecutive UTC days played. `current` is 0 once the chain is broken by today's date. */
  day: {
    current: number;
    best: number;
    freezes: number;
    playedToday: boolean;
    lastDay: string | null;
  };
}

export interface EarnedAchievement {
  id: string;
  tier: Tier;
  earnedAt: number;
  round: string | null;
  /** Signatures that prove it on chain: the ticket entries and the settle. */
  evidence: string[];
}

export interface QuestView {
  id: string;
  questId: string;
  periodKey: string;
  kind: QuestKind;
  name: string;
  description: string;
  target: number;
  progress: number;
  xp: number;
  state: QuestState;
  endsAt: number;
  /** Why it's locked, in plain words. */
  note?: string;
}

/** External events later waves send through `ingestExternalEvent()`. */
export const EXTERNAL_EVENT_TYPES = [
  "community.challenge.completed",
  "tournament.completed",
  "friend.activity",
  "followed.activity",
  "notification",
  // Partners (F9.6.07): played or won a sponsored vault; data {campaign, partner, xp, badge}
  "partner.played",
  "partner.won",
  // A credential was minted on chain for the wallet (solana-extras). Data: achievement, mint, signature.
  "ecosystem.credential.claimed",
] as const;
export type ExternalEventType = (typeof EXTERNAL_EVENT_TYPES)[number];
