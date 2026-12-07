// Owned by workstream: head-to-head. Challenge rows to API views. Wallets stay on this side of
// the API: a view carries profile cards (which already hide a hidden wallet), never a wallet
// beside a card (profiles/cards.ts).
import {
  type ChallengeSide,
  type ChallengeView,
  duelOutcome,
  NOT_LINKED,
  STAKE_DECIMALS,
} from "@safecrack/shared/challenges";
import { DEFAULT_AVATAR, offMask, type ProfileCard } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { getProfileCards } from "../profiles/cards";
import { effectiveStatus } from "./status";

export interface ChallengeRow {
  id: string;
  duel: string;
  challenger: string;
  opponent: string | null;
  pool: string;
  round: string;
  round_id: number | null;
  stake: number;
  message: string | null;
  status: string;
  parent_id: string | null;
  created_at: number;
  lock_ts: number | null;
  // joined
  d_accepted_by: string | null;
  d_accepted_at: number | null;
  d_settled_at: number | null;
  d_cancelled_at: number | null;
  d_voided: number | null;
  d_cs: number | null;
  d_os: number | null;
  d_winner: string | null;
  d_to_c: number | null;
  d_to_o: number | null;
  r_lock: number | null;
  r_mask: number | null;
  r_state: number | null;
  r_round_id: number | null;
  p_legs: string | null;
}

/** The query every view reads (one challenge or a page), without a WHERE clause. */
export const VIEW_SQL = `SELECT c.id, c.duel, c.challenger, c.opponent, c.pool, c.round, c.round_id, c.stake,
  c.message, c.status, c.parent_id, c.created_at, c.lock_ts,
  d.accepted_by AS d_accepted_by, d.accepted_at AS d_accepted_at, d.settled_at AS d_settled_at,
  d.cancelled_at AS d_cancelled_at, d.voided AS d_voided, d.challenger_score AS d_cs,
  d.opponent_score AS d_os, d.winner AS d_winner, d.to_challenger AS d_to_c, d.to_opponent AS d_to_o,
  r.lock_ts AS r_lock, r.result_mask AS r_mask, r.state AS r_state, r.round_id AS r_round_id,
  p.legs AS p_legs
FROM challenges c
LEFT JOIN duels d ON d.address = c.duel
LEFT JOIN rounds r ON r.address = c.round
LEFT JOIN pools p ON p.address = c.pool`;

interface LinkRow {
  duel: string;
  player: string;
  picks: number | null;
}

const toTokens = (units: number | null) => (units ?? 0) / 10 ** STAKE_DECIMALS;

function offMaskOf(legs: string | null): number {
  if (!legs) return 0;
  try {
    return offMask(JSON.parse(legs) as { kind: number }[]);
  } catch {
    return 0;
  }
}

/** A private profile's card without its name, for someone who is not in the duel. */
function anonymous(card: ProfileCard | null, strip: boolean): ProfileCard | null {
  if (!card || !strip || !card.private) return card;
  return { ...card, handle: null, displayName: null, avatar: DEFAULT_AVATAR, href: null };
}

/** Links of many duels in one query. */
export async function linksOf(
  env: Pick<Env, "DB">,
  duels: string[],
): Promise<Map<string, LinkRow[]>> {
  const out = new Map<string, LinkRow[]>();
  if (!duels.length) return out;
  const { results } = await env.DB.prepare(
    `SELECT duel, player, picks FROM duel_links WHERE duel IN (${duels.map(() => "?").join(",")})`,
  )
    .bind(...duels)
    .all<LinkRow>();
  for (const l of results) out.set(l.duel, [...(out.get(l.duel) ?? []), l]);
  return out;
}

/** Wallet of the opponent: the one who accepted, else the one named. */
export const opponentOf = (r: ChallengeRow) => r.d_accepted_by ?? r.opponent;

export async function buildViews(
  env: Env,
  rows: ChallengeRow[],
  viewer: string | null,
  now = Math.floor(Date.now() / 1000),
): Promise<ChallengeView[]> {
  if (!rows.length) return [];
  const links = await linksOf(
    env,
    rows.map((r) => r.duel),
  );
  const wallets = rows.flatMap((r) =>
    [r.challenger, opponentOf(r)].filter((w): w is string => !!w),
  );
  const cards = await getProfileCards(env, wallets, viewer ?? undefined);
  return rows.map((r) => {
    const rowLinks = links.get(r.duel) ?? [];
    const opp = opponentOf(r);
    const lockTs = r.r_lock ?? r.lock_ts;
    const status = effectiveStatus({
      stored: r.status,
      acceptedAt: r.d_accepted_at,
      settledAt: r.d_settled_at,
      cancelledAt: r.d_cancelled_at,
      linked: rowLinks.length,
      lockTs,
      now,
    });
    const picksOf = (w: string | null) => {
      const l = rowLinks.find((x) => x.player === w);
      return l ? (l.picks ?? null) : null;
    };
    const roundDone = r.r_state === 1 || r.r_state === 2;
    const voided = r.d_voided === 1 || r.r_state === 2;
    const mask = voided ? null : r.r_mask;
    // Prefer the program's own numbers (the DuelSettled event); a settle seen without its event
    // is scored here from the linked picks and the round's mask (same rule, ADR 0024 B).
    let scores: { c: number | null; o: number | null } = { c: r.d_cs, o: r.d_os };
    let outcome: ChallengeView["outcome"] = null;
    if (status === "settled" || (roundDone && (status === "accepted" || status === "linked"))) {
      const cp = picksOf(r.challenger);
      const op = picksOf(opp);
      const computed = duelOutcome({
        challengerPicks: cp ?? NOT_LINKED,
        opponentPicks: op ?? NOT_LINKED,
        mask: voided ? null : (mask ?? 0),
      });
      if (scores.c === null || scores.o === null) {
        scores = { c: computed.challengerScore, o: computed.opponentScore };
      }
      if (status === "settled") {
        const winner = r.d_winner
          ? r.d_winner === r.challenger
            ? "challenger"
            : "opponent"
          : "refund";
        const refund = winner === "refund" ? computed.refund : null;
        outcome = {
          winner,
          refund,
          toChallenger: toTokens(
            r.d_to_c ?? (winner === "challenger" ? r.stake * 2 : winner === "refund" ? r.stake : 0),
          ),
          toOpponent: toTokens(
            r.d_to_o ?? (winner === "opponent" ? r.stake * 2 : winner === "refund" ? r.stake : 0),
          ),
        };
      }
    }
    const side = (
      wallet: string | null,
      picks: number | null,
      score: number | null,
    ): ChallengeSide => ({
      // A private profile is only named to the other side of the duel, never to a link visitor.
      card: wallet ? anonymous(cards.get(wallet) ?? null, sideOfViewer === null) : null,
      picks,
      score,
    });
    const sideOfViewer: "challenger" | "opponent" | null =
      viewer && viewer === r.challenger
        ? "challenger"
        : viewer && viewer === opp
          ? "opponent"
          : null;
    const locked = lockTs !== null && now >= lockTs;
    const linkedByViewer = !!viewer && rowLinks.some((l) => l.player === viewer);
    const open = r.opponent === null;
    const candidate = !!viewer && viewer !== r.challenger && (open || viewer === r.opponent);
    const view: ChallengeView = {
      id: r.id,
      status,
      stake: toTokens(r.stake),
      message: r.message,
      open,
      createdAt: r.created_at,
      parentId: r.parent_id,
      round: {
        pool: r.pool,
        round: r.round,
        roundId: r.r_round_id ?? r.round_id,
        lockTs,
        mask,
        voided,
        offMask: offMaskOf(r.p_legs),
      },
      challenger: side(r.challenger, picksOf(r.challenger), scores.c),
      opponent: opp ? side(opp, picksOf(opp), scores.o) : null,
      outcome,
      you: {
        side: sideOfViewer,
        canAccept: status === "invited" && !locked && candidate,
        canDecline: status === "invited" && !locked && !!viewer && viewer === r.opponent,
        canCancel:
          sideOfViewer === "challenger" &&
          (status === "invited" ||
            status === "expired" ||
            status === "blocked" ||
            status === "declined"),
        canLink: status === "accepted" && !locked && !!sideOfViewer && !linkedByViewer,
        canSettle: (status === "accepted" || status === "linked") && roundDone && !!sideOfViewer,
        canRematch: status === "settled" && !!sideOfViewer,
      },
    };
    return view;
  });
}
