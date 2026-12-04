// Owned by workstream: progression. The pure fold: one wallet's settled rounds, oldest first,
// in; XP ledger rows, achievements, streaks and quest progress out. No I/O here.
//
// Determinism is the whole design (docs/adr/0009-streaks-and-xp-rules.md):
//   fold(empty, all rounds) === fold(fold(empty, older), newer)
// as long as rounds go in by (time, round address). The evaluator folds new rounds onto the
// saved state when they come after its watermark, and refolds the wallet from scratch when
// anything arrives out of order. Every output row has a deterministic id and timestamp.
import {
  ACHIEVEMENTS,
  type AchievementDef,
  type CallAsset,
  callResults,
  dailyKey,
  dayKey,
  nextStreak,
  type QuestDef,
  questSet,
  RULES_VERSION,
  seasonKey,
  STREAK_HIT_SCORE,
  type Tier,
  weekKey,
  weeklyKey,
  XP,
} from "@safecrack/shared";
import { questStatus } from "./quests";

export interface FoldTicket {
  address: string;
  picks: number;
  entrySlot: number | null;
  entrySig: string | null;
}

export interface FoldRound {
  round: string;
  /** Round time in unix seconds: lock time (or open/close time when the lock isn't known). */
  time: number;
  /** 1 settled, 2 void. */
  state: number;
  resultMask: number | null;
  closedSig: string | null;
  /** Asset of each of the five legs (stats.ts legAsset). */
  assets: CallAsset[];
  /** Mode isn't classic (vault-modes). */
  special: boolean;
  tickets: FoldTicket[];
}

export interface Season {
  id: string;
  startsAt: number;
  endsAt: number;
}

export interface PeriodAgg {
  rounds: number;
  tickets: number;
  calls: number;
  correct: number;
  /** Correct calls in a row: the current run and the longest in this period. */
  run: number;
  maxRun: number;
  /** Different UTC days played (weeks and seasons). */
  days: number;
  lastDay: string | null;
  /** Days: [correct] of the last day played before. Weeks: [correct, calls] of the week before. */
  ref: number[] | null;
  special: number;
  /** Quest id -> round address that completed it. */
  done: Record<string, string>;
}

export interface FoldState {
  v: number;
  /** Watermark: the last round folded, as [time, round address]. */
  last: [number, string] | null;
  rounds: number;
  tickets: number;
  calls: number;
  correct: number;
  perfect: number;
  assets: { SOL: [number, number]; BTC: [number, number] };
  win: { current: number; best: number };
  day: {
    current: number;
    best: number;
    last: string | null;
    freezes: number;
    freezeWeek: string | null;
  };
  /** Tickets counted toward the daily XP cap. */
  cap: { day: string | null; count: number };
  /** Best correct calls in one day, over days before the current one. */
  bestDayBefore: number;
  /** The last week played, for "beat last week's accuracy". */
  lastWeek: { key: string; correct: number; calls: number } | null;
  xp: number;
  earned: string[];
}

export interface LedgerEntry {
  id: string;
  source: "ticket" | "win-streak" | "day-streak" | "achievement";
  sourceId: string;
  amount: number;
  reason: string;
  signature: string | null;
  createdAt: number;
}

export interface Earned {
  id: string;
  tier: Tier;
  earnedAt: number;
  round: string;
  evidence: string[];
}

export interface FoldResult {
  state: FoldState;
  /** Every period the fold touched (plus the ones it was given). */
  periods: Map<string, PeriodAgg>;
  ledger: LedgerEntry[];
  achievements: Earned[];
}

export const emptyState = (): FoldState => ({
  v: RULES_VERSION,
  last: null,
  rounds: 0,
  tickets: 0,
  calls: 0,
  correct: 0,
  perfect: 0,
  assets: { SOL: [0, 0], BTC: [0, 0] },
  win: { current: 0, best: 0 },
  day: { current: 0, best: 0, last: null, freezes: 0, freezeWeek: null },
  cap: { day: null, count: 0 },
  bestDayBefore: 0,
  lastWeek: null,
  xp: 0,
  earned: [],
});

export const emptyPeriod = (ref: number[] | null = null): PeriodAgg => ({
  rounds: 0,
  tickets: 0,
  calls: 0,
  correct: 0,
  run: 0,
  maxRun: 0,
  days: 0,
  lastDay: null,
  ref,
  special: 0,
  done: {},
});

/** Order rounds are folded in. */
export const compareKey = (a: [number, string], b: [number, string]): number =>
  a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
export const roundKey = (r: Pick<FoldRound, "time" | "round">): [number, string] => [
  r.time,
  r.round,
];

const DAY_MS = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);
const prevWeek = (week: string) =>
  new Date(Date.parse(week) - 7 * DAY_MS).toISOString().slice(0, 10);

/** Period keys a round at `time` touches (used to load periods before an incremental fold). */
export function periodKeysFor(time: number, seasons: readonly Season[]): string[] {
  return [
    dailyKey(time),
    weeklyKey(time),
    ...seasons.filter((s) => time >= s.startsAt && time < s.endsAt).map((s) => seasonKey(s.id)),
  ];
}

/** Periods the fold reads from the saved state's last played day and its week (rollover). */
export function carryKeys(state: FoldState): string[] {
  if (!state.day.last) return [];
  return [`d-${state.day.last}`, `w-${weekKey(Date.parse(state.day.last) / 1000)}`];
}

const tierXp = (tier: Tier) => XP.tier[tier];

interface RoundCtx {
  day: PeriodAgg;
  seasons: { id: string; agg: PeriodAgg }[];
}

function met(def: AchievementDef, s: FoldState, ctx: RoundCtx, season?: PeriodAgg): boolean {
  const r = def.rule;
  switch (r.kind) {
    case "winStreak":
      return s.win.best >= r.n;
    case "dayStreak":
      return s.day.best >= r.n;
    case "accuracy":
      return s.calls >= r.minCalls && s.correct * 100 >= r.pct * s.calls;
    case "assetAccuracy": {
      const [c, n] = s.assets[r.asset];
      return n >= r.minCalls && c * 100 >= r.pct * n;
    }
    case "rounds":
      return s.rounds >= r.n;
    case "perfect":
      return s.perfect >= r.n;
    case "personalBestDay":
      return s.bestDayBefore >= r.minPrevious && ctx.day.correct > s.bestDayBefore;
    case "seasonRounds":
      return !!season && season.rounds >= r.n;
    case "seasonAccuracy":
      return !!season && season.calls >= r.minCalls && season.correct * 100 >= r.pct * season.calls;
  }
}

/**
 * Fold `rounds` (any order; sorted here) onto `start`. `periods` must hold the saved rows for
 * `periodKeysFor` each round and `carryKeys(start)`; missing ones start empty.
 */
export function fold(
  wallet: string,
  start: FoldState,
  rounds: readonly FoldRound[],
  seasons: readonly Season[],
  periods: Map<string, PeriodAgg> = new Map(),
): FoldResult {
  const s: FoldState = structuredClone(start);
  const ledger: LedgerEntry[] = [];
  const achievements: Earned[] = [];
  const period = (key: string, ref: number[] | null = null) => {
    let p = periods.get(key);
    if (!p) {
      p = emptyPeriod(ref);
      periods.set(key, p);
    }
    return p;
  };
  const earned = new Set(s.earned);
  const sorted = [...rounds].sort((a, b) => compareKey(roundKey(a), roundKey(b)));

  for (const r of sorted) {
    if (s.last && compareKey(roundKey(r), s.last) <= 0) {
      throw new Error(`fold: round ${r.round} is not after the watermark`);
    }
    s.last = roundKey(r);
    // Voided rounds (refunds) and rounds with no complete ticket change nothing.
    if (r.state !== 1 || r.resultMask === null || !r.tickets.length) continue;

    const t = r.time;
    const today = dayKey(t);
    const week = weekKey(t);
    const dk = dailyKey(t);
    const wk = weeklyKey(t);
    const tickets = [...r.tickets].sort(
      (a, b) =>
        (a.entrySlot ?? 0) - (b.entrySlot ?? 0) ||
        (a.address < b.address ? -1 : a.address > b.address ? 1 : 0),
    );
    const firstSig = tickets.find((x) => x.entrySig)?.entrySig ?? r.closedSig;

    // ---- day and week rollover (participation streak, freezes, references)
    if (s.day.last !== today) {
      let prevDayCorrect: number | null = null;
      if (s.day.last) {
        prevDayCorrect = period(`d-${s.day.last}`).correct;
        s.bestDayBefore = Math.max(s.bestDayBefore, prevDayCorrect);
        const lastWeekKey = weekKey(Date.parse(s.day.last) / 1000);
        if (lastWeekKey !== week) {
          const w = period(`w-${lastWeekKey}`);
          s.lastWeek = { key: lastWeekKey, correct: w.correct, calls: w.calls };
        }
      }
      const gap = s.day.last ? daysBetween(s.day.last, today) : 0;
      if (gap === 1) s.day.current += 1;
      else if (gap === 2 && s.day.freezes > 0) {
        // One missed day, covered by the week's freeze.
        s.day.freezes -= 1;
        s.day.current += 1;
      } else s.day.current = 1;
      s.day.best = Math.max(s.day.best, s.day.current);
      // One freeze for every week you play in; you can hold one.
      if (s.day.freezeWeek !== week) {
        s.day.freezeWeek = week;
        s.day.freezes = Math.min(1, s.day.freezes + 1);
      }
      s.day.last = today;
      period(dk, prevDayCorrect === null ? null : [prevDayCorrect]);
      if (s.day.current >= 2) {
        const amount = XP.dayStreakStep * Math.min(s.day.current, 7);
        ledger.push({
          id: `${wallet}:day-streak:${today}`,
          source: "day-streak",
          sourceId: today,
          amount,
          reason: `${s.day.current}-day streak`,
          signature: firstSig,
          createdAt: t,
        });
        s.xp += amount;
      }
    }
    const weekRef =
      s.lastWeek && s.lastWeek.key === prevWeek(week)
        ? [s.lastWeek.correct, s.lastWeek.calls]
        : null;
    const day = period(dk);
    const wkAgg = period(wk, weekRef);
    const seasonAggs = seasons
      .filter((x) => t >= x.startsAt && t < x.endsAt)
      .map((x) => ({ id: x.id, agg: period(seasonKey(x.id)) }));
    const aggs = [day, wkAgg, ...seasonAggs.map((x) => x.agg)];

    // ---- tickets
    if (s.cap.day !== today) s.cap = { day: today, count: 0 };
    let best = 0;
    for (const tk of tickets) {
      const results = callResults(tk.picks, r.resultMask);
      const score = results.filter(Boolean).length;
      best = Math.max(best, score);
      s.tickets += 1;
      s.calls += results.length;
      s.correct += score;
      if (score === results.length) s.perfect += 1;
      results.forEach((ok, i) => {
        const asset = r.assets[i];
        if (asset === "SOL" || asset === "BTC") {
          s.assets[asset][1] += 1;
          if (ok) s.assets[asset][0] += 1;
        }
        for (const a of [day, wkAgg]) {
          a.run = ok ? a.run + 1 : 0;
          a.maxRun = Math.max(a.maxRun, a.run);
        }
      });
      for (const a of aggs) {
        a.tickets += 1;
        a.calls += results.length;
        a.correct += score;
      }
      s.cap.count += 1;
      if (s.cap.count <= XP.ticketsPerDayCap) {
        const perfect = score === results.length;
        const amount = XP.ticket + XP.correctCall * score + (perfect ? XP.perfect : 0);
        ledger.push({
          id: `${wallet}:ticket:${tk.address}`,
          source: "ticket",
          sourceId: tk.address,
          amount,
          reason: perfect ? "ticket, vault cracked" : `ticket, ${score} of ${results.length} right`,
          signature: tk.entrySig,
          createdAt: t,
        });
        s.xp += amount;
      }
    }

    // ---- round-level counts
    s.rounds += 1;
    for (const a of aggs) {
      a.rounds += 1;
      if (r.special) a.special += 1;
      if (a.lastDay !== today) {
        a.days += 1;
        a.lastDay = today;
      }
    }

    // ---- winning streak: a round counts when the best ticket got a majority right
    const hit = best >= STREAK_HIT_SCORE;
    s.win = nextStreak(s.win, hit);
    if (hit && s.win.current >= 2) {
      const amount = XP.winStreakStep * Math.min(s.win.current, 5);
      ledger.push({
        id: `${wallet}:win-streak:${r.round}`,
        source: "win-streak",
        sourceId: r.round,
        amount,
        reason: `${s.win.current} good rounds in a row`,
        signature: r.closedSig,
        createdAt: t,
      });
      s.xp += amount;
    }

    // ---- quests of this day and week (completion is sticky)
    for (const [key, agg] of [
      [dk, day],
      [wk, wkAgg],
    ] as const) {
      for (const q of questSet(key) as QuestDef[]) {
        if (agg.done[q.id]) continue;
        if (questStatus(q, agg).done) agg.done[q.id] = r.round;
      }
    }

    // ---- achievements
    const evidence = [...tickets.map((x) => x.entrySig), r.closedSig].filter(
      (x): x is string => !!x,
    );
    const ctx: RoundCtx = { day, seasons: seasonAggs };
    const grant = (id: string, def: AchievementDef) => {
      earned.add(id);
      achievements.push({ id, tier: def.tier, earnedAt: t, round: r.round, evidence });
      const amount = tierXp(def.tier);
      ledger.push({
        id: `${wallet}:achievement:${id}`,
        source: "achievement",
        sourceId: id,
        amount,
        reason: `badge: ${def.name}`,
        signature: r.closedSig,
        createdAt: t,
      });
      s.xp += amount;
    };
    for (const def of ACHIEVEMENTS) {
      if (def.seasonal) {
        for (const se of ctx.seasons) {
          const id = `${def.id}@${se.id}`;
          if (!earned.has(id) && met(def, s, ctx, se.agg)) grant(id, def);
        }
      } else if (!earned.has(def.id) && met(def, s, ctx)) grant(def.id, def);
    }
  }
  s.earned = [...earned].sort();
  s.v = RULES_VERSION;
  return { state: s, periods, ledger, achievements };
}
