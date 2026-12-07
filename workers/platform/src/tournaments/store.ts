// Tournament registry reads (D1) with a short per-isolate cache. The registry is read-heavy and
// changes a few times a day, so a page view costs no D1 read inside the cache window and nothing
// ever writes KV from a request (ADR 0020).
import {
  type EntryRules,
  type ScoringRules,
  TOURNAMENT_ID_RE,
  type TournamentKind,
  type TournamentStatus,
  type TournamentView,
} from "@safecrack/shared";
import type { Env } from "../lib/env";

/** Worker var: only "on" serves the routes and runs the job. */
export const enabled = (env: Pick<Env, "FEATURE_TOURNAMENTS">): boolean =>
  env.FEATURE_TOURNAMENTS === "on";

export interface TournamentRow {
  id: string;
  kind: TournamentKind;
  title: string;
  description: string;
  status: TournamentStatus;
  starts_at: number;
  ends_at: number;
  register_until: number;
  pool: string | null;
  rules: string;
  rules_hash: string | null;
  entry: string;
  prize_total: number;
  prize_shares: string;
  organizer: string;
  community_id: string | null;
  series_id: string | null;
  chain_id: number | null;
  chain_address: string | null;
  funded: number;
  root: string | null;
  published_root: string | null;
  root_sig: string | null;
  claim_deadline: number | null;
  claims: number;
  reclaimed: number;
  entrants: number;
  cursor_slot: number;
  cursor_round: string;
  cursor_ticket: string;
  scored_at: number | null;
  score_tick_at: number;
  rescored: number;
  held: number;
  final_step: number;
  final_cursor: string;
  stats: string | null;
  created_at: number;
  updated_at: number;
}

export const COLUMNS = `id, kind, title, description, status, starts_at, ends_at, register_until,
  pool, rules, rules_hash, entry, prize_total, prize_shares, organizer, community_id, series_id,
  chain_id, chain_address, funded, root, published_root, root_sig, claim_deadline, claims, reclaimed, entrants,
  cursor_slot, cursor_round, cursor_ticket, scored_at, score_tick_at, rescored, held, final_step, final_cursor, stats,
  created_at, updated_at`;

const parse = <T>(s: string | null, fallback: T): T => {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

export const rulesOf = (r: Pick<TournamentRow, "rules">): ScoringRules =>
  parse(r.rules, {} as ScoringRules);
export const entryOf = (r: Pick<TournamentRow, "entry">): EntryRules => parse(r.entry, {});
export const sharesOf = (r: Pick<TournamentRow, "prize_shares">): number[] =>
  parse(r.prize_shares, []);

export function toView(r: TournamentRow): TournamentView {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    description: r.description,
    status: r.status,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    registerUntil: r.register_until,
    entrants: r.entrants,
    maxEntrants: entryOf(r).maxEntrants ?? null,
    rules: rulesOf(r),
    entry: entryOf(r),
    rulesHash: r.rules_hash,
    prizeTotal: String(r.prize_total),
    prizeShares: sharesOf(r),
    chain: r.chain_address
      ? {
          address: r.chain_address,
          funded: String(r.funded),
          root: r.root,
          claimDeadline: r.claim_deadline ?? 0,
          claims: r.claims,
          reclaimed: r.reclaimed === 1,
        }
      : null,
    seriesId: r.series_id,
    communityId: r.community_id,
    pool: r.pool,
    updatedAt: r.scored_at,
    nextRoundAt: null,
  };
}

const CACHE_MS = 30_000;
const CACHE_MAX = 200;
const one = new Map<string, { at: number; row: TournamentRow | null }>();
let listCache: { at: number; rows: TournamentRow[] } | null = null;

export const clearTournamentCache = () => {
  one.clear();
  listCache = null;
};

/** One tournament by id, cached 30 s per isolate (unknown ids too, so a 404 costs nothing). */
export async function getTournament(
  env: Pick<Env, "DB">,
  id: string,
  fresh = false,
): Promise<TournamentRow | null> {
  if (!TOURNAMENT_ID_RE.test(id)) return null;
  const hit = one.get(id);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.row;
  const row =
    (await env.DB.prepare(`SELECT ${COLUMNS} FROM tournaments WHERE id = ?1`)
      .bind(id)
      .first<TournamentRow>()) ?? null;
  if (one.size >= CACHE_MAX) one.clear();
  one.set(id, { at: Date.now(), row });
  return row;
}

/** Every tournament that isn't a draft: live and upcoming first, then the last 60 finished. */
export async function listTournaments(env: Pick<Env, "DB">): Promise<TournamentRow[]> {
  if (listCache && Date.now() - listCache.at < CACHE_MS) return listCache.rows;
  const { results } = await env.DB.prepare(
    `SELECT ${COLUMNS} FROM tournaments
      WHERE held = 0 AND (status IN ('open', 'live', 'scoring')
         OR id IN (SELECT id FROM tournaments WHERE held = 0 AND status IN ('paid', 'cancelled')
                   ORDER BY ends_at DESC LIMIT 60))
      ORDER BY starts_at DESC, id LIMIT 200`,
  ).all<TournamentRow>();
  listCache = { at: Date.now(), rows: results };
  return results;
}
