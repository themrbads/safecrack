// Owned by workstream: public-api. The only way data leaves the public API.
//
// Every public response is built here from a reader's row, then parsed through the shared zod
// schema, which drops any field the schema does not name. Nothing outside this file (and the
// routes that call it) may put a database row in a response. Rules this file keeps:
//   - a person is only ever a ProfileCard from getProfileCards(env, wallets, undefined), the
//     anonymous viewer, and the card goes out alone: never the Map key (the wallet);
//   - ticket data is aggregate (counts, splits), never a pick list tied to a wallet;
//   - no field echoes the caller's query.
import {
  type PublicPerson,
  type PublicVault,
  type PublicVaultDetail,
  zBoard,
  zBoardRow,
  zCommunity,
  zCommunityDetail,
  zProfile,
  zPublicPerson,
  zStats,
  zVault,
  zVaultCrowd,
  zVaultDetail,
  zVaultResult,
} from "@safecrack/shared/public-api";
import { legAsset } from "@safecrack/shared";
import type { z } from "zod";
import { CLASSIC_LEGS, parseLegs } from "../insights/crowd";
import type { roundDetail } from "../insights/history";

export type PoolInfo = {
  address: string;
  kind: number;
  legs: string;
  stake: number;
  round_secs: number;
};

/** A round row as the vault list reads it (round_crowd joined to rounds). */
export interface VaultRow {
  round: string;
  pool: string;
  round_id: number | null;
  mode: string;
  state: number;
  lock_ts: number | null;
  end_ts: number | null;
  tickets: number;
}

type Detail = Awaited<ReturnType<typeof roundDetail>>;

const statusOf = (state: number): PublicVault["status"] =>
  state === 1 ? "settled" : state === 2 ? "void" : "active";
/** roundDetail names the state; the public API calls an open vault "active". */
const statusOfName = (name: Detail["state"]): PublicVault["status"] =>
  name === "settled" ? "settled" : name === "void" ? "void" : "active";

function questionsOf(pool: PoolInfo | undefined) {
  const legs = pool ? parseLegs(pool.legs) : CLASSIC_LEGS;
  return legs.map((l, i) => ({ n: i + 1, label: l.label, asset: legAsset(l, pool?.kind ?? 0) }));
}

const stakeOf = (pool: PoolInfo | undefined) => String(pool?.stake ?? 0);

export function vaultOf(r: VaultRow, pool: PoolInfo | undefined): PublicVault {
  return zVault.parse({
    address: r.round,
    pool: r.pool,
    roundId: r.round_id === null ? null : String(r.round_id),
    mode: r.mode,
    status: statusOf(r.state),
    lockTs: r.lock_ts,
    endTs: r.end_ts,
    stake: stakeOf(pool),
    tickets: r.tickets,
    questions: questionsOf(pool),
  });
}

/** A vault that is scheduled but has not opened: no account yet, only the slot. */
export function upcomingOf(
  pool: PoolInfo,
  mode: string,
  lockTs: number,
  roundSecs: number,
): PublicVault {
  return zVault.parse({
    address: null,
    pool: pool.address,
    roundId: null,
    mode,
    status: "upcoming",
    lockTs,
    endTs: lockTs + roundSecs,
    stake: stakeOf(pool),
    tickets: 0,
    questions: questionsOf(pool),
  });
}

function pricesOf(d: Detail) {
  return d.prices.map((p) => ({
    asset: p.asset,
    start: p.start,
    end: p.end,
    moveBps: p.moveBps,
  }));
}

export function detailOf(d: Detail, mode: string, pool: PoolInfo | undefined): PublicVaultDetail {
  return zVaultDetail.parse({
    address: d.address,
    pool: d.pool,
    roundId: d.roundId,
    mode,
    status: statusOfName(d.state),
    lockTs: d.lockTs,
    endTs: d.endTs,
    stake: stakeOf(pool),
    tickets: d.crowd.tickets,
    questions: questionsOf(pool),
    closedAt: d.closedAt,
    result: d.outcome.result,
    pot: d.outcome.pot,
    winners: d.outcome.winners,
    prices: pricesOf(d),
  });
}

export function resultOf(d: Detail): z.infer<typeof zVaultResult> {
  return zVaultResult.parse({
    address: d.address,
    roundId: d.roundId,
    status: statusOfName(d.state),
    result: d.outcome.result,
    answers: d.questions.map((q) => ({ n: q.n, label: q.label, answer: q.result })),
    pot: d.outcome.pot,
    winners: d.outcome.winners,
    share: d.outcome.share,
    paidScore: d.outcome.paidScore,
    closedAt: d.closedAt,
    prices: pricesOf(d),
  });
}

export function crowdOf(d: Detail): z.infer<typeof zVaultCrowd> {
  return zVaultCrowd.parse({
    address: d.address,
    roundId: d.roundId,
    status: statusOfName(d.state),
    tickets: d.crowd.tickets,
    legs: d.crowd.legs.map((l, i) => ({ n: i + 1, ...l })),
    majorityRight: d.crowd.majorityRight,
    calls: d.crowd.calls,
    crowdWrong: d.crowd.crowdWrong,
    curve: d.crowd.curve,
  });
}

// ---------------------------------------------------------------------------------------------
// People. A person is a profile card from getProfileCards(env, wallets, undefined): the anonymous
// viewer. The wallet goes out only when the owner left it public AND the profile is public.

export interface CardLike {
  wallet: string | null;
  handle: string | null;
  displayName: string | null;
  avatar: string;
  walletHidden: boolean;
  private: boolean;
}

export function personOf(card: CardLike): PublicPerson {
  return zPublicPerson.parse({
    handle: card.handle,
    displayName: card.displayName,
    avatar: card.avatar,
    wallet: card.walletHidden || card.private ? null : card.wallet,
  });
}

export function profileOf(
  card: CardLike,
  p: { bio: string | null; created_at: number | null } | null,
) {
  return zProfile.parse({
    person: personOf(card),
    bio: p?.bio ?? null,
    createdAt: p?.created_at ?? null,
  });
}

export function statsOf(summary: string | null, updatedAt: number | null) {
  return zStats.parse({ stats: summary ? JSON.parse(summary) : null, updatedAt });
}

export interface BoardRead {
  head: Record<string, unknown>;
  rows: {
    wallet: string;
    score: number;
    calls: number;
    correct: number;
    tickets: number;
    perfect: number;
    streak: number;
  }[];
  startRank: number;
}

/**
 * A board page. `cards` is the Map from getProfileCards: it is only looked up by wallet here and
 * its keys never leave. Players who opted out of boards are skipped (their rank is not reused).
 */
export function boardOf(
  board: string,
  got: BoardRead,
  cards: Map<string, CardLike & { hideFromBoards: boolean }>,
  next: string | null,
): z.infer<typeof zBoard> {
  const head = got.head as {
    period: unknown;
    metric: string;
    minCalls: number;
    computedAt: number | null;
    stale: boolean;
    totals: unknown;
  };
  const data = got.rows.flatMap((r, i) => {
    const card = cards.get(r.wallet);
    if (!card || card.hideFromBoards) return [];
    return [
      zBoardRow.parse({
        rank: got.startRank + i,
        person: card.private ? null : personOf(card),
        score: r.score,
        calls: r.calls,
        correct: r.correct,
        accuracy: r.calls > 0 ? r.correct / r.calls : null,
        tickets: r.tickets,
        perfect: r.perfect,
        streak: r.streak,
      }),
    ];
  });
  return zBoard.parse({
    board,
    period: head.period,
    metric: head.metric,
    minCalls: head.minCalls,
    computedAt: head.computedAt,
    stale: head.stale,
    totals: head.totals,
    data,
    next,
  });
}

export interface CommunityRowLike {
  id: string;
  slug: string;
  name: string;
  description: string;
  image: string | null;
  join_mode: "open" | "request" | "invite";
  tags: string;
  kind: "starter" | "player" | "creator";
  verified_creator: number;
  member_count: number;
}

const tagsOf = (json: string): string[] => {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
};

export const communityOf = (r: CommunityRowLike) =>
  zCommunity.parse({
    id: r.id,
    slug: r.slug,
    name: r.name,
    description: r.description,
    image: r.image,
    joinMode: r.join_mode,
    tags: tagsOf(r.tags),
    kind: r.kind,
    verifiedCreator: r.verified_creator === 1,
    memberCount: r.member_count,
  });

export function communityDetailOf(
  r: CommunityRowLike & {
    rules: string;
    created_at: number;
    last_active_at: number;
  },
  owner: PublicPerson | null,
) {
  return zCommunityDetail.parse({
    ...communityOf(r),
    rules: tagsOf(r.rules),
    createdAt: r.created_at,
    lastActiveAt: r.last_active_at,
    owner,
  });
}
