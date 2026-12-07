// Owned by workstream: spectator-events. The public shape of a challenge: sides, standings and
// top players as profile cards. A wallet never leaves this file: lists carry cards only, and a
// hidden wallet shows as its handle or "Hidden player".
import { cardName } from "@safecrack/shared";
import {
  CHALLENGE_PRESETS,
  type ChallengePerson,
  type ChallengeSideView,
  type ChallengeSummary,
  type ChallengeView,
  rate,
} from "@safecrack/shared/community-challenges";
import type { Env } from "../lib/env";
import { blockedSet, communityAccess, getProfileCards } from "./deps";
import { type ChallengeRow, nowSecs, type SideRow } from "./store";

const TOP_SHOWN = 5;

interface CommunityBits {
  id: string;
  slug: string;
  name: string;
}
interface StandingRow {
  side: string;
  score: number | null;
  joined: number;
  qualifying: number;
  ranked: number;
  rank: number | null;
}

async function communitiesById(
  env: Pick<Env, "DB">,
  ids: string[],
): Promise<Map<string, CommunityBits>> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return new Map();
  const { results } = await env.DB.prepare(
    `SELECT id, slug, name FROM communities WHERE id IN (${uniq.map(() => "?").join(",")})`,
  )
    .bind(...uniq)
    .all<CommunityBits>();
  return new Map(results.map((c) => [c.id, c]));
}

const pct = (score: number | null, kind: string): number | null =>
  score === null || kind === "new_members" ? null : Math.round(score * 1000) / 10;

function sideLabel(kind: string, s: SideRow, c: CommunityBits | undefined): string {
  if (kind === "camp") return `${s.camp} camp`;
  if (kind === "versus") return c?.name ?? "Community";
  return c?.name ?? "Players";
}

/** Standing rows and live participant counts of many challenges in one round trip. */
async function standingsOf(env: Pick<Env, "DB">, ids: string[]) {
  if (!ids.length)
    return { standings: new Map<string, StandingRow[]>(), joined: new Map<string, number>() };
  const marks = ids.map(() => "?").join(",");
  const [st, jc] = await env.DB.batch([
    env.DB.prepare(
      `SELECT challenge, side, score, joined, qualifying, ranked, rank FROM cc_standings WHERE challenge IN (${marks})`,
    ).bind(...ids),
    env.DB.prepare(
      `SELECT challenge, side, COUNT(*) AS n FROM cc_participants WHERE challenge IN (${marks}) GROUP BY challenge, side`,
    ).bind(...ids),
  ]);
  const standings = new Map<string, StandingRow[]>();
  for (const r of (st?.results ?? []) as (StandingRow & { challenge: string })[]) {
    standings.set(r.challenge, [...(standings.get(r.challenge) ?? []), r]);
  }
  const joined = new Map<string, number>();
  for (const r of (jc?.results ?? []) as { challenge: string; side: string; n: number }[])
    joined.set(`${r.challenge}:${r.side}`, r.n);
  return { standings, joined };
}

/** Summaries for a list: no player lists, 3 reads however many challenges. */
export async function summaries(
  env: Pick<Env, "DB">,
  rows: ChallengeRow[],
): Promise<ChallengeSummary[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const marks = ids.map(() => "?").join(",");
  const { results: sideRows } = await env.DB.prepare(
    `SELECT * FROM cc_sides WHERE challenge IN (${marks}) ORDER BY side`,
  )
    .bind(...ids)
    .all<SideRow>();
  const cmap = await communitiesById(env, [
    ...rows.map((r) => r.host_community),
    ...sideRows.map((s) => s.community_id),
  ]);
  const { standings, joined } = await standingsOf(env, ids);
  return rows.map((r) => {
    const sides = sideRows.filter((s) => s.challenge === r.id);
    const st = standings.get(r.id) ?? [];
    const host = cmap.get(r.host_community) ?? {
      id: r.host_community,
      slug: "",
      name: "Community",
    };
    return {
      id: r.id,
      kind: r.kind,
      title: r.title,
      status: r.status,
      startsAt: r.starts_at,
      endsAt: r.ends_at,
      host,
      sides: sides.map((s) => {
        const row = st.find((x) => x.side === s.side);
        return {
          side: s.side,
          label: sideLabel(r.kind, s, cmap.get(s.community_id)),
          scorePct: pct(row?.score ?? null, r.kind),
          rank: row?.rank ?? null,
          joined: joined.get(`${r.id}:${s.side}`) ?? 0,
        };
      }),
      winner: r.winner,
      tie: !!r.tie,
    };
  });
}

/** The full page of one challenge for `viewer` (null = signed out). */
export async function challengeView(
  env: Env,
  row: ChallengeRow,
  sides: SideRow[],
  viewer: string | null,
): Promise<ChallengeView> {
  const preset = CHALLENGE_PRESETS[row.kind];
  const cmap = await communitiesById(env, [
    row.host_community,
    ...sides.map((s) => s.community_id),
  ]);
  const { standings, joined } = await standingsOf(env, [row.id]);
  const st = standings.get(row.id) ?? [];

  // Top players of each side, as cards. new_members has no player list (a count only).
  const tops = new Map<
    string,
    { wallet: string; rounds: number; correct: number; calls: number }[]
  >();
  if (row.kind !== "new_members") {
    const per = await env.DB.batch(
      sides.map((s) =>
        env.DB.prepare(
          `SELECT wallet, rounds, correct, calls FROM cc_participants
            WHERE challenge = ?1 AND side = ?2 AND rounds >= ?3 AND calls > 0
            ORDER BY correct * 1.0 / calls DESC, rounds DESC, wallet LIMIT ${TOP_SHOWN + 10}`,
        ).bind(row.id, s.side, preset.minRounds),
      ),
    );
    for (const [i, s] of sides.entries()) {
      tops.set(
        s.side,
        (per[i]?.results ?? []) as {
          wallet: string;
          rounds: number;
          correct: number;
          calls: number;
        }[],
      );
    }
  }
  const blocked = viewer ? await blockedSet(env, viewer) : new Set<string>();
  const wallets = [...tops.values()]
    .flat()
    .map((t) => t.wallet)
    .filter((w) => !blocked.has(w));
  const cards = await getProfileCards(env, wallets, viewer ?? undefined);

  const sideViews: ChallengeSideView[] = sides.map((s) => {
    const c = cmap.get(s.community_id);
    const standing = st.find((x) => x.side === s.side);
    const top: ChallengePerson[] = (tops.get(s.side) ?? [])
      .filter((t) => !blocked.has(t.wallet))
      .slice(0, TOP_SHOWN)
      .map((t) => {
        const card = cards.get(t.wallet);
        return {
          name: card ? cardName(card) : "Hidden player",
          handle: card?.handle ?? null,
          avatar: card?.avatar ?? "ring-0",
          href: card?.href ?? null,
          hidden: card?.walletHidden ?? true,
          pct: Math.round(rate(t) * 1000) / 10,
          rounds: t.rounds,
        };
      });
    return {
      side: s.side,
      label: sideLabel(row.kind, s, c),
      community: c ?? null,
      invite: s.invite,
      score: standing?.score ?? null,
      scorePct: pct(standing?.score ?? null, row.kind),
      joined: joined.get(`${row.id}:${s.side}`) ?? standing?.joined ?? 0,
      qualifying: standing?.qualifying ?? 0,
      ranked: !!standing?.ranked,
      rank: standing?.rank ?? null,
      top,
    };
  });

  let you: ChallengeView["you"] = null;
  if (viewer) {
    const mine = await env.DB.prepare(
      "SELECT side FROM cc_participants WHERE challenge = ?1 AND wallet = ?2",
    )
      .bind(row.id, viewer)
      .first<{ side: string }>();
    const roles = await Promise.all(
      sides.map(async (s) => (await communityAccess(env, s.community_id, viewer)).role),
    );
    const now = nowSecs();
    const open = row.status === "live" && now < row.ends_at && row.kind !== "new_members";
    you = {
      joined: !!mine,
      side: mine?.side ?? null,
      canJoin: open && !mine && roles.some((r) => !!r),
      canManage:
        (await communityAccess(env, row.host_community, viewer)).role === "owner" ||
        (await communityAccess(env, row.host_community, viewer)).role === "admin",
    };
  }
  const host = cmap.get(row.host_community) ?? {
    id: row.host_community,
    slug: "",
    name: "Community",
  };
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    status: row.status,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    rules: preset.lines,
    minRounds: preset.minRounds,
    sides: sideViews,
    winner: row.winner,
    tie: !!row.tie,
    you,
    host,
    updatedAt: row.updated_at,
  };
}
