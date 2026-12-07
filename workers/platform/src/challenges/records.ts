// Owned by workstream: head-to-head. Records, rivalries and the challenge leaderboard rollup.
// A "settled duel" here is one where both sides linked and the round was not voided; refunds
// because of a void or an unlinked side are not records (ADR 0024 C).
import {
  BOARD_MIN_DUELS,
  BOARD_WASH_PAIR_DUELS,
  type RecordView,
} from "@safecrack/shared/challenges";
import type { Env } from "../lib/env";

export interface ScoredDuel {
  challenger: string;
  opponent: string;
  winner: string | null;
  stake: number;
  settledAt: number;
}

const SCORED = `settled_at IS NOT NULL AND voided = 0 AND challenger_score >= 0 AND opponent_score >= 0
  AND challenger IS NOT NULL AND COALESCE(accepted_by, invited) IS NOT NULL`;

interface DuelRow {
  challenger: string;
  opp: string;
  winner: string | null;
  stake: number;
  settled_at: number;
}
const toScored = (r: DuelRow): ScoredDuel => ({
  challenger: r.challenger,
  opponent: r.opp,
  winner: r.winner,
  stake: r.stake,
  settledAt: r.settled_at,
});

/** The newest 200 scored duels of a wallet (a record is a view over these, never stored). */
export async function scoredDuelsOf(env: Pick<Env, "DB">, wallet: string): Promise<ScoredDuel[]> {
  const { results } = await env.DB.prepare(
    `SELECT challenger, COALESCE(accepted_by, invited) AS opp, winner, stake, settled_at FROM duels
     WHERE (challenger = ?1 OR accepted_by = ?1 OR invited = ?1) AND ${SCORED}
     ORDER BY settled_at DESC LIMIT 200`,
  )
    .bind(wallet)
    .all<DuelRow>();
  return results.filter((r) => r.challenger === wallet || r.opp === wallet).map(toScored);
}

/** Wins, losses, ties, streak (newest first: + wins, - losses), staked and won play-USDC units. */
export function recordFrom(wallet: string, duels: ScoredDuel[]) {
  let wins = 0;
  let losses = 0;
  let ties = 0;
  let staked = 0;
  let won = 0;
  let streak = 0;
  let streakOpen = true;
  for (const d of duels) {
    staked += d.stake;
    const result = d.winner === null ? "tie" : d.winner === wallet ? "win" : "loss";
    if (result === "win") {
      wins++;
      won += d.stake;
    } else if (result === "loss") losses++;
    else ties++;
    if (streakOpen) {
      const sign = result === "win" ? 1 : result === "loss" ? -1 : 0;
      if (sign === 0 || (streak !== 0 && Math.sign(streak) !== sign)) streakOpen = false;
      else streak += sign;
    }
  }
  return { wins, losses, ties, settled: duels.length, streak, staked, won };
}

export const toRecordView = (
  card: RecordView["card"],
  r: ReturnType<typeof recordFrom>,
): RecordView => ({
  card,
  wins: r.wins,
  losses: r.losses,
  ties: r.ties,
  settled: r.settled,
  streak: r.streak,
  staked: r.staked / 1_000_000,
  won: r.won / 1_000_000,
});

export interface BoardTotals {
  wins: number;
  losses: number;
  ties: number;
  settled: number;
  won: number;
}

const day = (ts: number) => Math.floor(ts / 86_400);
const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Per-wallet totals for the board. Wash rule (ADR 0024 C): a pair with more than
 * BOARD_WASH_PAIR_DUELS duels in the window counts one duel per UTC day toward the board (the
 * first of the day), so two wallets of one person can't farm it. Records still show every duel.
 */
export function boardTotals(duels: ScoredDuel[]): Map<string, BoardTotals> {
  const perPair = new Map<string, number>();
  for (const d of duels)
    perPair.set(
      pairKey(d.challenger, d.opponent),
      (perPair.get(pairKey(d.challenger, d.opponent)) ?? 0) + 1,
    );
  const seen = new Set<string>();
  const out = new Map<string, BoardTotals>();
  const add = (w: string, f: (t: BoardTotals) => void) => {
    const t = out.get(w) ?? { wins: 0, losses: 0, ties: 0, settled: 0, won: 0 };
    f(t);
    out.set(w, t);
  };
  for (const d of [...duels].sort((a, b) => a.settledAt - b.settledAt)) {
    const key = pairKey(d.challenger, d.opponent);
    if ((perPair.get(key) ?? 0) > BOARD_WASH_PAIR_DUELS) {
      const daily = `${key}|${day(d.settledAt)}`;
      if (seen.has(daily)) continue;
      seen.add(daily);
    }
    for (const w of [d.challenger, d.opponent]) {
      add(w, (t) => {
        t.settled++;
        if (d.winner === null) t.ties++;
        else if (d.winner === w) {
          t.wins++;
          t.won += d.stake;
        } else t.losses++;
      });
    }
  }
  return out;
}

/** Ranked rows: at least BOARD_MIN_DUELS, by wins then win rate then fewer duels. */
export function rankBoard(totals: Map<string, BoardTotals>, skip: ReadonlySet<string>) {
  return [...totals.entries()]
    .filter(([w, t]) => t.settled >= BOARD_MIN_DUELS && !skip.has(w))
    .sort(
      ([, a], [, b]) =>
        b.wins - a.wins || b.wins / b.settled - a.wins / a.settled || a.settled - b.settled,
    );
}

export { SCORED, toScored };
export type { DuelRow };
