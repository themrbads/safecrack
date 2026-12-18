// Standings pages: raw rows from tournament_scores ranked in SQL (RANK() over the qualified
// rows), 50 a page, 30 s isolate cache of the raw rows. Names and privacy come from the profile
// cards on every request. A wallet is never sent: a row carries its card (or "Hidden player")
// and the viewer's own row is flagged `you`.
import {
  type PersonCard,
  type StandingRow,
  type StandingsPage,
  TOURNAMENT_LIMITS,
} from "@safecrack/shared";
import type { Env } from "../lib/env";
import { getProfileCards } from "../profiles/cards";
import { blockedSet } from "../safety";
import { followingIds } from "../social/graph";
import type { TournamentRow } from "./store";

export interface RawRow {
  wallet: string;
  points: number;
  rounds: number;
  perfect: number;
  last_at: number;
  qualified: number;
  rank: number;
}

const RANKED = `WITH ranked AS (
  SELECT wallet, points, rounds, perfect, last_at, qualified,
         CASE WHEN qualified = 1
              THEN RANK() OVER (PARTITION BY qualified ORDER BY points DESC, last_at ASC, rounds DESC)
              ELSE 0 END AS rank
    FROM tournament_scores WHERE tournament_id = ?1)`;
const ORDER = "ORDER BY qualified DESC, points DESC, last_at ASC, rounds DESC, wallet ASC";

const CACHE_MS = 30_000;
const CACHE_MAX = 100;
const cache = new Map<string, { at: number; rows: RawRow[]; total: number }>();
export const clearStandingsCache = () => cache.clear();

/** The offset a cursor stands for. Cursors are plain offsets: no wallet in them. */
export function parseCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  const n = Number(cursor);
  return Number.isInteger(n) && n >= 0 && n < 100_000 ? n : 0;
}

export async function rawPage(
  env: Pick<Env, "DB">,
  tournamentId: string,
  offset: number,
  viewer: string | null,
): Promise<{ rows: RawRow[]; total: number; me: RawRow | null }> {
  const key = `${tournamentId}:${offset}`;
  const hit = cache.get(key);
  const fresh = hit && Date.now() - hit.at < CACHE_MS;
  const statements: D1PreparedStatement[] = [];
  if (!fresh) {
    statements.push(
      env.DB.prepare(`${RANKED} SELECT * FROM ranked ${ORDER} LIMIT ?2 OFFSET ?3`).bind(
        tournamentId,
        TOURNAMENT_LIMITS.pageSize,
        offset,
      ),
      env.DB.prepare(`SELECT COUNT(*) AS n FROM tournament_scores WHERE tournament_id = ?1`).bind(
        tournamentId,
      ),
    );
  }
  if (viewer) {
    statements.push(
      env.DB.prepare(`${RANKED} SELECT * FROM ranked WHERE wallet = ?2`).bind(tournamentId, viewer),
    );
  }
  const out = statements.length ? await env.DB.batch(statements) : [];
  let rows: RawRow[];
  let total: number;
  if (fresh && hit) {
    rows = hit.rows;
    total = hit.total;
  } else {
    rows = (out[0]?.results ?? []) as RawRow[];
    total = ((out[1]?.results?.[0] as { n: number } | undefined)?.n ?? 0) as number;
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(key, { at: Date.now(), rows, total });
  }
  const meRes = viewer ? (out[out.length - 1]?.results?.[0] as RawRow | undefined) : undefined;
  return { rows, total, me: meRes ?? null };
}

type Card = Awaited<ReturnType<typeof getProfileCards>> extends Map<string, infer C> ? C : never;

/** What a list may show of a person: the card alone, nothing for a private or hidden-from-boards player. */
export function personOf(card: Card | undefined, you: boolean): PersonCard {
  if (!card || (card.hideFromBoards && !you)) {
    return {
      handle: null,
      displayName: null,
      avatar: "ring-0",
      href: null,
      hidden: true,
      wallet: null,
    };
  }
  const priv = card.private && !you;
  return {
    handle: priv ? null : card.handle,
    displayName: priv ? null : card.displayName,
    avatar: priv ? "ring-0" : card.avatar,
    href: card.href,
    hidden: false,
    wallet: null,
  };
}

export async function standingsPage(
  env: Env,
  t: TournamentRow,
  viewer: string | null,
  cursor: string | undefined,
): Promise<StandingsPage> {
  const offset = parseCursor(cursor);
  const { rows, total, me } = await rawPage(env, t.id, offset, viewer);
  const wallets = rows.map((r) => r.wallet);
  if (me) wallets.push(me.wallet);
  const [cards, following, blocked] = await Promise.all([
    getProfileCards(env, wallets, viewer ?? undefined),
    viewer ? followingIds(env, viewer) : Promise.resolve([] as string[]),
    viewer ? blockedSet(env, viewer) : Promise.resolve(new Set<string>()),
  ]);
  const friends = new Set(following);
  const shape = (r: RawRow): StandingRow => {
    const you = r.wallet === viewer;
    const person = personOf(cards.get(r.wallet), you);
    return {
      rank: r.rank,
      person,
      points: r.points,
      rounds: r.rounds,
      perfect: r.perfect,
      qualified: r.qualified === 1,
      you,
      // Only a row shown by name can say "you follow them": on a "Hidden player" or private row
      // the flag would let a follower pick out the person.
      friend:
        !you &&
        !person.hidden &&
        person.handle !== null &&
        friends.has(r.wallet) &&
        !blocked.has(r.wallet),
    };
  };
  const onPage = me ? rows.some((r) => r.wallet === me.wallet) : false;
  const end = offset + rows.length;
  return {
    tournamentId: t.id,
    updatedAt: t.scored_at,
    rows: rows.map(shape),
    me: me && !onPage ? shape(me) : null,
    next: end < total ? String(end) : null,
    total,
  };
}
