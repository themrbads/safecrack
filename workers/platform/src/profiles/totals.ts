// Owned by workstream: profiles-stats. Headline totals for a few wallets at once, for other
// features (insights' compare panel, leaderboards, tournaments). One indexed D1 query over the
// flat player_stats columns: no ticket scans, no JSON parsing.
//
// Private profiles are left out for everyone but their owner, so callers can show what comes
// back. Pair the result with getProfileCards to name people; never send wallets of hidden
// wallets to clients (see cards.ts).
import { percent, wilsonLowerBound } from "@safecrack/shared";
import type { Env } from "../lib/env";

export interface PlayerTotals {
  vaults: number;
  tickets: number;
  voided: number;
  calls: number;
  correct: number;
  /** Whole percent, null with no calls. */
  accuracy: number | null;
  /** Wilson lower bound (0..1): rank by this, not by accuracy, so 2 of 2 doesn't beat 60 of 80. */
  wilson: number;
  perfect: number;
  sol: { correct: number; total: number };
  btc: { correct: number; total: number };
  yesCalls: number;
  noCalls: number;
  currentStreak: number;
  bestStreak: number;
  /** Owner payouts, base units as a decimal string. */
  payout: string;
  firstPlayedAt: number | null;
  lastPlayedAt: number | null;
}

interface TotalsRow {
  wallet: string;
  vaults: number;
  tickets: number;
  voided: number;
  calls: number;
  correct: number;
  perfect: number;
  sol_calls: number;
  sol_correct: number;
  btc_calls: number;
  btc_correct: number;
  yes_calls: number;
  no_calls: number;
  current_streak: number;
  best_streak: number;
  payout: number;
  first_played_at: number | null;
  last_played_at: number | null;
  private: number | null;
  hidden: number | null;
}

/** The most wallets one call takes (D1 binds at most 100 parameters per statement). */
export const TOTALS_MAX_WALLETS = 90;

/**
 * Totals for up to 90 wallets. Wallets with no settled tickets, and private profiles and hidden
 * wallets (unless the viewer owns them), are missing from the Map.
 */
export async function getPlayerTotals(
  env: Pick<Env, "DB">,
  wallets: readonly string[],
  viewer?: string,
): Promise<Map<string, PlayerTotals>> {
  const unique = [...new Set(wallets)];
  if (unique.length > TOTALS_MAX_WALLETS) {
    throw new RangeError(`getPlayerTotals takes at most ${TOTALS_MAX_WALLETS} wallets`);
  }
  const out = new Map<string, PlayerTotals>();
  if (!unique.length) return out;
  const { results } = await env.DB.prepare(
    `SELECT s.wallet, s.vaults, s.tickets, s.voided, s.calls, s.correct, s.perfect,
       s.sol_calls, s.sol_correct, s.btc_calls, s.btc_correct, s.yes_calls, s.no_calls,
       s.current_streak, s.best_streak, s.payout, s.first_played_at, s.last_played_at,
       p.profile_visibility = 'private' AS private, p.wallet_visibility = 'hidden' AS hidden
     FROM player_stats s LEFT JOIN profiles p ON p.wallet = s.wallet
     WHERE s.wallet IN (${unique.map(() => "?").join(",")})`,
  )
    .bind(...unique)
    .all<TotalsRow>();
  for (const r of results) {
    // A hidden wallet's numbers would tie it to a handle, so only its owner gets them.
    if ((r.private === 1 || r.hidden === 1) && r.wallet !== viewer) continue;
    out.set(r.wallet, {
      vaults: r.vaults,
      tickets: r.tickets,
      voided: r.voided,
      calls: r.calls,
      correct: r.correct,
      accuracy: percent({ correct: r.correct, total: r.calls }),
      wilson: Number(wilsonLowerBound(r.correct, r.calls).toFixed(4)),
      perfect: r.perfect,
      sol: { correct: r.sol_correct, total: r.sol_calls },
      btc: { correct: r.btc_correct, total: r.btc_calls },
      yesCalls: r.yes_calls,
      noCalls: r.no_calls,
      currentStreak: r.current_streak,
      bestStreak: r.best_streak,
      payout: String(r.payout),
      firstPlayedAt: r.first_played_at,
      lastPlayedAt: r.last_played_at,
    });
  }
  return out;
}
