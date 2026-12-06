// Owned by workstream: profiles-stats. Totals -> the stats JSON the profile routes serve.
// Computed once per rollup write and stored in player_stats.summary, so a read is one row.
import {
  CALL_ASSETS,
  type CallAsset,
  CONSISTENCY_MIN_TICKETS,
  consistency,
  insights,
  LEGS,
  MARKET_CONDITIONS,
  type MarketCondition,
  type PlayerTotals,
  percent,
  type Tally,
  wilsonLowerBound,
} from "@safecrack/shared";

export interface TallyOut {
  correct: number;
  total: number;
  /** Whole percent, null with no calls. */
  pct: number | null;
}

const out = (t: Tally): TallyOut => ({ correct: t.correct, total: t.total, pct: percent(t) });

export interface StatsSummary {
  totals: {
    vaults: number;
    tickets: number;
    voided: number;
    calls: number;
    correct: number;
    incorrect: number;
    perfect: number;
    /** Owner payouts, base units as a decimal string. */
    payout: string;
  };
  accuracy: {
    overall: TallyOut;
    /** Wilson lower bound (0..1): the ranking number. */
    wilson: number;
    byAsset: Record<CallAsset, TallyOut>;
    byMode: Record<string, TallyOut>;
    byCondition: Record<MarketCondition, TallyOut>;
    /** By UTC hour the vault locked. */
    byHour: TallyOut[];
  };
  tendencies: {
    yes: TallyOut;
    no: TallyOut;
    /** Share of calls that were YES, whole percent. */
    yesShare: number | null;
  };
  weekly: (TallyOut & { week: string; tickets?: number })[];
  participation: {
    firstPlayedAt: number | null;
    lastPlayedAt: number | null;
    activeWeeks: number;
    vaultsPerActiveWeek: number | null;
  };
  streak: { current: number; best: number; history: number[] };
  bestRound: { round: string; score: number; payout: string; lockTs: number } | null;
  /** Stddev of weekly accuracy in points; null until `consistencyMinTickets` tickets. */
  consistency: number | null;
  consistencyMinTickets: number;
  favouriteMode: string | null;
  insights: { strengths: string[]; improvements: string[] };
  updatedAt: number;
}

export function buildSummary(t: PlayerTotals, now: number): StatsSummary {
  const weeks = Object.keys(t.byWeek).sort();
  const yesNo = t.yes.total + t.no.total;
  const modes = Object.entries(t.byMode).sort((a, b) => b[1].total - a[1].total);
  return {
    totals: {
      vaults: t.vaults,
      tickets: t.tickets,
      voided: t.voided,
      calls: t.calls.total,
      correct: t.calls.correct,
      incorrect: t.calls.total - t.calls.correct,
      perfect: t.perfect,
      payout: String(t.payout),
    },
    accuracy: {
      overall: out(t.calls),
      wilson: Number(wilsonLowerBound(t.calls.correct, t.calls.total).toFixed(4)),
      byAsset: Object.fromEntries(CALL_ASSETS.map((a) => [a, out(t.byAsset[a])])) as Record<
        CallAsset,
        TallyOut
      >,
      byMode: Object.fromEntries(modes.map(([m, v]) => [m, out(v)])),
      byCondition: Object.fromEntries(
        MARKET_CONDITIONS.map((c) => [c, out(t.byCondition[c])]),
      ) as Record<MarketCondition, TallyOut>,
      byHour: t.byHour.map(out),
    },
    tendencies: {
      yes: out(t.yes),
      no: out(t.no),
      yesShare: yesNo ? Math.round((t.yes.total / yesNo) * 100) : null,
    },
    weekly: weeks.map((week) => {
      const tally = t.byWeek[week] as Tally;
      return { week, ...out(tally), tickets: t.ticketsByWeek?.[week] ?? tally.total / LEGS };
    }),
    participation: {
      firstPlayedAt: t.firstPlayedAt,
      lastPlayedAt: t.lastPlayedAt,
      activeWeeks: weeks.length,
      vaultsPerActiveWeek: weeks.length ? Number((t.vaults / weeks.length).toFixed(1)) : null,
    },
    streak: {
      current: t.streak.current,
      best: t.streak.best,
      history: [...(t.streakRuns ?? []), ...(t.streak.current > 0 ? [t.streak.current] : [])],
    },
    bestRound: t.bestRound && { ...t.bestRound, payout: String(t.bestRound.payout) },
    consistency: roundOrNull(
      consistency(
        weeks.map((w) => t.byWeek[w] as Tally),
        t.tickets,
      ),
    ),
    consistencyMinTickets: CONSISTENCY_MIN_TICKETS,
    favouriteMode: modes[0]?.[0] ?? null,
    insights: insights(t),
    updatedAt: now,
  };
}

const roundOrNull = (x: number | null) => (x === null ? null : Number(x.toFixed(1)));
