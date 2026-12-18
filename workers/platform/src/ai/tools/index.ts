// Owned by workstream: ai-assistant. The assistant's tools (brief section 4): the only way the
// model gets facts. Rules for every tool here:
//   - `wallet` is never an argument; it is ctx.wallet, from the session.
//   - A tool reads precomputed rows with one or two indexed reads, never a table scan.
//   - It returns small JSON with `source` and `asOf`, or `{ available: false, reason }`.
//   - It never returns another player's numbers or any wallet but the caller's. Anyone else is not
//     reachable from here at all, so a hidden wallet can't leak through a tool.
import {
  CALL_ASSETS,
  INSIGHT_MIN_CALLS,
  STREAK_HIT_SCORE,
  compareByWilson,
  streaks as streaksOf,
} from "@safecrack/shared";
import type { ToolResult } from "@safecrack/shared/ai";
import { RULES, RULES_TEXT_VERSION, RULE_TOPICS } from "@safecrack/shared/ai-rules";
import { z } from "zod";
import { parsePattern } from "../../insights/crowd";
import { findRound, roundDetail, searchRounds } from "../../insights/history";
import { COMPARE_TICKETS, playerVsCrowd, ticketsVsCrowd } from "../../insights/summary";
import { liveStreaks } from "../../routes/progression";
import type { FoldState } from "../../progression/fold";
import {
  PLAYER_TICKETS,
  type PlayerTicket,
  WINDOWS,
  callTally,
  inWindow,
  loadPlayerTickets,
  picksPattern,
  resultPattern,
  tallyOf,
} from "./player";
import { getTool, registerTool } from "./registry";

const signedOut = (source: string): ToolResult => ({
  available: false,
  source,
  reason: "signed_out",
});
const none = (source: string, reason = "no_settled_tickets"): ToolResult => ({
  available: false,
  source,
  reason,
});

const asOfOf = (t: readonly PlayerTicket[]) => {
  const latest = t[0];
  return latest ? (latest.roundId ?? latest.lockTs) : null;
};

const windowArg = z.enum(["7d", "30d", "all"]).default("30d");
const assetArg = z.enum(CALL_ASSETS).optional();
const dateArg = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional();
const dayStart = (d: string) => Math.floor(Date.parse(`${d}T00:00:00Z`) / 1000);

const truncation = (all: readonly PlayerTicket[]) => ({
  /** The tools read your newest tickets only; true when older ones may exist. */
  truncated: all.length >= PLAYER_TICKETS * 0.9,
  ticketsRead: all.length,
});

export function registerAssistantTools(): void {
  registerTool({
    name: "get_my_stats",
    description:
      "The player's own calls: how many were right, accuracy, perfect tickets, by asset and vault type, over 7 days, 30 days or all recent tickets. Use for 'how accurate have my SOL calls been'.",
    args: z.object({
      asset: assetArg,
      mode: z
        .string()
        .regex(/^[a-z_]{1,24}$/)
        .optional(),
      window: windowArg,
    }),
    async run(ctx, a) {
      if (!ctx.wallet) return signedOut("player_tickets");
      const all = await loadPlayerTickets(ctx, ctx.wallet);
      const rows = all.filter(
        (t) => inWindow(t, a.window, ctx.now) && (!a.mode || t.mode === a.mode),
      );
      if (rows.length === 0) return none("player_tickets");
      const calls = callTally(rows, a.asset);
      if (calls.total === 0) return none("player_tickets", "no_calls_for_that_asset");
      return {
        available: true,
        source: "player_tickets",
        asOf: asOfOf(all),
        data: {
          window: a.window,
          asset: a.asset ?? "all",
          mode: a.mode ?? "all",
          tickets: rows.length,
          calls,
          perfectTickets: rows.filter((t) => t.right === t.live).length,
          bestScore: Math.max(...rows.map((t) => t.right)),
          since: rows[rows.length - 1]?.day ?? null,
          ...truncation(all),
        },
      };
    },
  });

  registerTool({
    name: "get_my_streaks",
    description:
      "The player's winning streak (vaults in a row where their best ticket got at least 3 calls right) and daily play streak, current and best. Use for 'what is my longest winning streak'.",
    args: z.object({}),
    async run(ctx) {
      if (!ctx.wallet) return signedOut("player_progress");
      const row = await ctx.env.DB.prepare(
        "SELECT state, updated_at FROM player_progress WHERE wallet = ?1",
      )
        .bind(ctx.wallet)
        .first<{ state: string; updated_at: number }>()
        .catch(() => null);
      if (row) {
        const live = liveStreaks(JSON.parse(row.state) as FoldState, ctx.now);
        return {
          available: true,
          source: "player_progress",
          asOf: row.updated_at,
          data: {
            winStreak: live.win,
            dayStreak: {
              current: live.day.current,
              best: live.day.best,
              freezes: live.day.freezes,
            },
            winStreakMeans: `vaults in a row where your best ticket got at least ${STREAK_HIT_SCORE} calls right`,
          },
        };
      }
      const all = await loadPlayerTickets(ctx, ctx.wallet);
      if (all.length === 0) return none("player_progress");
      const bestPerRound = new Map<string, { ts: number; right: number }>();
      for (const t of all) {
        const cur = bestPerRound.get(t.round);
        if (!cur || t.right > cur.right)
          bestPerRound.set(t.round, { ts: t.lockTs, right: t.right });
      }
      const hits = [...bestPerRound.values()]
        .sort((x, y) => x.ts - y.ts)
        .map((v) => v.right >= STREAK_HIT_SCORE);
      const s = streaksOf(hits);
      return {
        available: true,
        source: "player_tickets",
        asOf: asOfOf(all),
        data: {
          winStreak: { current: s.current, best: s.best },
          winStreakMeans: `vaults in a row where your best ticket got at least ${STREAK_HIT_SCORE} calls right`,
          basedOnRecentTicketsOnly: true,
          ...truncation(all),
        },
      };
    },
  });

  registerTool({
    name: "get_my_history",
    description:
      "The player's own recent vaults, newest first: round id, day, score, perfect or not. Optional asset and date range. At most 20 rows. Use for 'summarise my last vaults' or 'how did I do on June 3'.",
    args: z.object({
      asset: assetArg,
      from: dateArg,
      to: dateArg,
      limit: z.number().int().min(1).max(20).default(10),
    }),
    async run(ctx, a) {
      if (!ctx.wallet) return signedOut("player_tickets");
      const all = await loadPlayerTickets(ctx, ctx.wallet);
      const rows = all
        .filter((t) => (!a.from || t.day >= a.from) && (!a.to || t.day <= a.to))
        .filter((t) => !a.asset || t.assets.includes(a.asset))
        .slice(0, a.limit);
      if (rows.length === 0) return none("player_tickets");
      return {
        available: true,
        source: "player_tickets",
        asOf: asOfOf(all),
        data: {
          vaults: rows.map((t) => ({
            roundId: t.roundId,
            day: t.day,
            mode: t.mode,
            right: t.right,
            outOf: t.live,
            perfect: t.right === t.live,
            yourPicks: picksPattern(t),
            result: resultPattern(t),
          })),
          ...truncation(all),
        },
      };
    },
  });

  registerTool({
    name: "compare_me_to_crowd",
    description:
      "How the player's calls compare with the crowd's majority over the same vaults, and how often they went against the crowd and who was right. Use for 'how often do I disagree with the crowd'.",
    args: z.object({ window: windowArg }),
    async run(ctx, a) {
      if (!ctx.wallet) return signedOut("round_crowd");
      const days = WINDOWS[a.window];
      const from = days === null ? 0 : ctx.now - days * 86_400;
      const rows = await ticketsVsCrowd(ctx.env.DB, [ctx.wallet], from);
      if (rows.length === 0) return none("round_crowd");
      const v = playerVsCrowd(rows);
      return {
        available: true,
        source: "round_crowd",
        asOf: ctx.now,
        data: {
          window: a.window,
          rounds: v.rounds,
          tickets: v.tickets,
          you: { correct: v.you.correct, total: v.you.total, pct: v.you.pct },
          crowd: { correct: v.crowd.correct, total: v.crowd.total, pct: v.crowd.pct },
          wentWithMajority: v.withMajority,
          wentAgainstMajority: v.againstMajority,
          ticketsReadAtMost: COMPARE_TICKETS,
        },
      };
    },
  });

  registerTool({
    name: "get_strengths",
    description:
      "The player's best and weakest groups of calls, by asset (SOL, BTC, pair, other), vault type (mode) or leg position (call 1 to 5). Only groups with at least 10 calls count. Use for 'what are my strongest categories'.",
    args: z.object({ by: z.enum(["asset", "mode", "leg"]).default("asset") }),
    async run(ctx, a) {
      if (!ctx.wallet) return signedOut("player_tickets");
      const all = await loadPlayerTickets(ctx, ctx.wallet);
      if (all.length === 0) return none("player_tickets");
      const groups = new Map<string, { correct: number; total: number }>();
      const bump = (key: string, ok: boolean) => {
        const g = groups.get(key) ?? { correct: 0, total: 0 };
        g.total++;
        if (ok) g.correct++;
        groups.set(key, g);
      };
      for (const t of all)
        t.hits.forEach((h, i) => {
          if (h === null) return;
          bump(
            a.by === "asset"
              ? (t.assets[i] ?? "other")
              : a.by === "mode"
                ? t.mode
                : `call ${i + 1}`,
            h,
          );
        });
      const rows = [...groups].map(([key, g]) => ({ key, ...g }));
      const ranked = rows.filter((r) => r.total >= INSIGHT_MIN_CALLS).sort(compareByWilson);
      if (ranked.length === 0)
        return none("player_tickets", `fewer than ${INSIGHT_MIN_CALLS} calls in every group`);
      const show = (r: { key: string; correct: number; total: number }) => ({
        name: r.key,
        ...tallyOf(r.correct, r.total),
      });
      return {
        available: true,
        source: "player_tickets",
        asOf: asOfOf(all),
        data: {
          by: a.by,
          groups: ranked.map(show),
          strongest: ranked[0]?.key,
          weakest: ranked.length > 1 ? ranked[ranked.length - 1]?.key : null,
          minCalls: INSIGHT_MIN_CALLS,
          tooFewCalls: rows.filter((r) => r.total < INSIGHT_MIN_CALLS).map((r) => r.key),
          ...truncation(all),
        },
      };
    },
  });

  registerTool({
    name: "get_round",
    description:
      "One finished or open vault by its round number: the five calls, the result, the crowd split, prices, pot and winners, and the player's own tickets in it. Use for 'what happened in round 4812'.",
    args: z.object({
      roundId: z.string().regex(/^\d{1,19}$/),
      pool: z.string().max(44).optional(),
    }),
    async run(ctx, a) {
      const found = await findRound(ctx.env.DB, a.roundId, a.pool);
      if (found === "conflict") return none("rounds", "several_vaults_share_that_number");
      if (!found) return none("rounds", "round_not_found");
      const d = await roundDetail(ctx.env.DB, found, ctx.wallet ?? undefined);
      return {
        available: true,
        source: "rounds",
        asOf: d.roundId,
        data: {
          roundId: d.roundId,
          state: d.state,
          questions: d.questions.map((q) => ({ n: q.n, label: q.label, result: q.result })),
          prices: d.prices.map((p) => ({ asset: p.asset, moveBps: p.moveBps })),
          crowd: {
            tickets: d.crowd.tickets,
            legs: d.crowd.legs.map((l) => ({
              yesPct: l.yesPct,
              majority: l.majority,
              majorityRight: l.majorityRight,
            })),
          },
          result: d.outcome.result,
          pot: d.outcome.pot,
          winners: d.outcome.winners,
          // Our own tickets only, and never the `poster` wallet of a tail.
          yourTickets: d.mine.map((t) => ({
            pattern: t.pattern,
            score: t.score,
            outcome: t.outcome,
          })),
        },
      };
    },
  });

  registerTool({
    name: "search_rounds",
    description:
      "Find past vaults by asset, date range, result pattern (like 'YYNNY', '?' for any) or whether the crowd got it wrong. At most 10, newest first. Use for 'when did the crowd last miss on BTC'.",
    args: z.object({
      asset: assetArg,
      from: dateArg,
      to: dateArg,
      result: z
        .string()
        .regex(/^[YNyn?]{5}$/)
        .optional(),
      crowd: z.enum(["wrong", "right"]).optional(),
      limit: z.number().int().min(1).max(10).default(5),
    }),
    async run(ctx, a) {
      const result = a.result ? (parsePattern(a.result) ?? undefined) : undefined;
      const page = await searchRounds(
        ctx.env.DB,
        {
          asset: a.asset,
          from: a.from ? dayStart(a.from) : undefined,
          to: a.to ? dayStart(a.to) + 86_400 : undefined,
          result,
          crowd: a.crowd,
          state: 1,
        },
        a.limit,
        undefined,
      );
      if (page.items.length === 0) return none("round_crowd", "no_matching_vaults");
      return {
        available: true,
        source: "round_crowd",
        asOf: page.items[0]?.roundId ?? ctx.now,
        data: {
          vaults: page.items.map((r) => ({
            roundId: r.roundId,
            day: r.day,
            mode: r.mode,
            tickets: r.tickets,
            result: r.result,
            crowdWrong: r.crowdWrong,
            winners: r.winners,
          })),
        },
      };
    },
  });

  registerTool({
    name: "get_rules",
    description:
      "How Safecrack works: vaults, tickets and the pot, rollover, tailing, starter vaults, wallet and getting started, voided vaults, vault types. Use for any 'how does ... work' question.",
    args: z.object({ topic: z.enum(RULE_TOPICS) }),
    async run(_ctx, a) {
      const r = RULES[a.topic];
      return {
        available: true,
        source: RULES_TEXT_VERSION,
        asOf: RULES_TEXT_VERSION,
        data: { title: r.title, facts: r.facts },
      };
    },
  });

  // The two summary tools belong to ai-market-community. Until it registers the real ones (same
  // names, loaded after this function), they say "not ready" and the assistant says so.
  const pending = (name: string, description: string, args: z.ZodType) => {
    if (getTool(name)) return;
    registerTool({
      name,
      description,
      args,
      run: async () => ({ available: false, source: name, reason: "not_ready_yet" }),
    });
  };
  pending(
    "get_market_brief",
    "The latest short AI market summary for SOL or BTC (a cached summary of recent price moves and the crowd).",
    z.object({ asset: z.enum(["SOL", "BTC"]) }),
  );
  pending(
    "get_discussion_digest",
    "A cached summary of recent discussion in a public scope: the whole community board, SOL, BTC or a community id.",
    z.object({ scope: z.string().regex(/^[a-z0-9_:-]{1,64}$/) }),
  );
}
