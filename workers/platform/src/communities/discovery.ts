// Owned by workstream: communities. GET /discover/communities (F5.7, P10.02). Every mode reads a
// bounded list (precomputed trending row, an index-ordered top 100, or a capped IN query) and
// never shows private or archived communities. docs/research/community-discovery-ranking.md.
import {
  type CommunitySummary,
  type CommunityTag,
  type DiscoverMode,
  SEARCH_MAX,
  skeleton,
} from "@safecrack/shared/communities";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { followingIds } from "./deps";
import { readJobState } from "./stats";
import { COMMUNITY_COLS, type CommunityRow, parseJsonArray, toSummary } from "./store";

const LIVE = "visibility = 'public' AND archived_at IS NULL";
const LIST_MAX = 20;

async function rowsByIds(env: Pick<Env, "DB">, ids: string[]): Promise<CommunityRow[]> {
  if (!ids.length) return [];
  const marks = ids.map((_, i) => `?${i + 1}`).join(",");
  const { results } = await env.DB.prepare(
    `SELECT ${COMMUNITY_COLS} FROM communities WHERE id IN (${marks}) AND ${LIVE}`,
  )
    .bind(...ids)
    .all<CommunityRow>();
  const byId = new Map(results.map((r) => [r.id, r]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

async function popular(env: Pick<Env, "DB">, limit: number): Promise<CommunityRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${COMMUNITY_COLS} FROM communities WHERE ${LIVE}
     ORDER BY member_count DESC, id LIMIT ?1`,
  )
    .bind(limit)
    .all<CommunityRow>();
  return results;
}

/** Ids of communities the wallet is active in (at most 20 by the join cap). */
export async function joinedIds(env: Pick<Env, "DB">, wallet: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT community_id FROM community_members WHERE wallet = ?1 AND status = 'active'",
  )
    .bind(wallet)
    .all<{ community_id: string }>();
  return results.map((r) => r.community_id);
}

/** Jaccard overlap of tag sets: shared / all. */
export function tagOverlap(a: readonly string[], b: readonly string[]): number {
  if (!a.length || !b.length) return 0;
  const sa = new Set(a);
  const shared = b.filter((t) => sa.has(t)).length;
  return shared / new Set([...a, ...b]).size;
}

/** Rank the 100 largest public communities by tag overlap with `tags`, minus `exclude`. */
async function byTags(
  env: Pick<Env, "DB">,
  tags: readonly string[],
  exclude: Set<string>,
): Promise<CommunityRow[]> {
  if (!tags.length) return [];
  const pool = await popular(env, 100);
  return pool
    .filter((r) => !exclude.has(r.id))
    .map((r) => ({ r, score: tagOverlap(tags, parseJsonArray(r.tags)) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.r.member_count - a.r.member_count)
    .slice(0, LIST_MAX)
    .map((x) => x.r);
}

export async function interestTags(env: Pick<Env, "DB">, wallet: string): Promise<CommunityTag[]> {
  const r = await env.DB.prepare("SELECT tags FROM community_interests WHERE wallet = ?1")
    .bind(wallet)
    .first<{ tags: string }>();
  return parseJsonArray<CommunityTag>(r?.tags);
}

export async function setInterestTags(env: Pick<Env, "DB">, wallet: string, tags: string[]) {
  await env.DB.prepare(
    `INSERT INTO community_interests (wallet, tags, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (wallet) DO UPDATE SET tags = ?2, updated_at = ?3`,
  )
    .bind(wallet, JSON.stringify([...new Set(tags)]), Math.floor(Date.now() / 1000))
    .run();
}

export interface DiscoverResult {
  mode: DiscoverMode;
  communities: (CommunitySummary & { reason?: string })[];
  /** Set when a personal mode had nothing to go on and fell back (e.g. "popular"). */
  fallback?: DiscoverMode;
}

export async function discover(
  env: Env,
  mode: DiscoverMode,
  viewer: string | null,
  opts: { q?: string; tag?: CommunityTag },
): Promise<DiscoverResult> {
  const personal = mode === "recommended" || mode === "interests" || mode === "followed";
  if (personal && !viewer) throw new ApiException("unauthorized", "Sign in first");
  let rows: CommunityRow[] = [];
  let fallback: DiscoverMode | undefined;
  const reasons = new Map<string, string>();

  switch (mode) {
    case "trending": {
      const state = await readJobState(env);
      const ids = parseJsonArray<string>(state.get("trending"));
      rows = await rowsByIds(env, ids);
      if (!rows.length) {
        rows = await popular(env, 50);
        fallback = "popular";
      }
      break;
    }
    case "popular":
      rows = await popular(env, 50);
      break;
    case "creators": {
      const { results } = await env.DB.prepare(
        `SELECT ${COMMUNITY_COLS} FROM communities WHERE ${LIVE} AND kind = 'creator'
         ORDER BY verified_creator DESC, member_count DESC, id LIMIT 50`,
      ).all<CommunityRow>();
      rows = results;
      break;
    }
    case "recommended": {
      const joined = await joinedIds(env, viewer as string);
      const mine = await rowsByIdsAny(env, joined);
      const tags = [...new Set(mine.flatMap((r) => parseJsonArray(r.tags)))];
      rows = await byTags(env, tags, new Set(joined));
      if (!rows.length) {
        const pool = await popular(env, 40);
        rows = pool.filter((r) => !joined.includes(r.id)).slice(0, LIST_MAX);
        fallback = "popular";
      }
      break;
    }
    case "interests": {
      const tags = opts.tag ? [opts.tag] : await interestTags(env, viewer as string);
      const joined = await joinedIds(env, viewer as string);
      rows = await byTags(env, tags, new Set(joined));
      break;
    }
    case "followed": {
      // The first 100 people you follow (D1 binds at most 100 values per query).
      const follows = (await followingIds(env, viewer as string)).slice(0, 100);
      if (!follows.length) break;
      const joined = new Set(await joinedIds(env, viewer as string));
      const marks = follows.map((_, i) => `?${i + 1}`).join(",");
      const { results } = await env.DB.prepare(
        `SELECT m.community_id AS id, COUNT(*) AS n FROM community_members m
           JOIN communities c ON c.id = m.community_id
           LEFT JOIN privacy_settings ps ON ps.wallet = m.wallet
         WHERE m.wallet IN (${marks}) AND m.status = 'active'
           AND COALESCE(ps.appear_in_suggestions, 1) = 1
           AND c.visibility = 'public' AND c.archived_at IS NULL
         GROUP BY m.community_id ORDER BY n DESC, c.member_count DESC LIMIT 40`,
      )
        .bind(...follows)
        .all<{ id: string; n: number }>();
      const picks = results.filter((r) => !joined.has(r.id)).slice(0, LIST_MAX);
      for (const p of picks) {
        reasons.set(
          p.id,
          p.n === 1 ? "1 player you follow is here" : `${p.n} players you follow are here`,
        );
      }
      rows = await rowsByIds(
        env,
        picks.map((p) => p.id),
      );
      break;
    }
    case "search": {
      const q = (opts.q ?? "").trim().toLowerCase().slice(0, SEARCH_MAX);
      if (q.length < 2 && !opts.tag) {
        throw new ApiException("bad_request", "Type at least 2 letters");
      }
      // Prefix of the look-alike key only (the unique index on slug_key answers it as a range);
      // a tag filter looks at the 200 largest live communities, never the whole table.
      const key = skeleton(q);
      const tagClause = opts.tag ? "AND tags LIKE ?3 ESCAPE '\\'" : "AND ?3 IS NULL";
      const { results } = await env.DB.prepare(
        `SELECT ${COMMUNITY_COLS} FROM (
           SELECT ${COMMUNITY_COLS} FROM communities
           WHERE ${LIVE} AND slug_key >= ?1 AND slug_key < ?1 || '\uffff'
           ORDER BY member_count DESC, id LIMIT 200)
         WHERE 1 = 1 ${tagClause}
         ORDER BY member_count DESC, id LIMIT ${LIST_MAX}`,
      )
        .bind(key, null, opts.tag ? `%"${opts.tag}"%` : null)
        .all<CommunityRow>();
      rows = results;
      break;
    }
  }
  return {
    mode,
    communities: rows.map((r) => ({
      ...toSummary(r),
      ...(reasons.has(r.id) ? { reason: reasons.get(r.id) } : {}),
    })),
    ...(fallback ? { fallback } : {}),
  };
}

/** Rows by id including private ones (the viewer's own memberships). */
async function rowsByIdsAny(env: Pick<Env, "DB">, ids: string[]): Promise<CommunityRow[]> {
  if (!ids.length) return [];
  const marks = ids.map((_, i) => `?${i + 1}`).join(",");
  const { results } = await env.DB.prepare(
    `SELECT ${COMMUNITY_COLS} FROM communities WHERE id IN (${marks})`,
  )
    .bind(...ids)
    .all<CommunityRow>();
  return results;
}

/** The viewer's own communities (any visibility), for "My communities". */
export async function myCommunities(env: Pick<Env, "DB">, wallet: string) {
  const { results } = await env.DB.prepare(
    `SELECT ${COMMUNITY_COLS.replace(/(\w+)/g, "c.$1")}, m.role AS my_role, m.status AS my_status
       FROM community_members m JOIN communities c ON c.id = m.community_id
     WHERE m.wallet = ?1 AND m.status IN ('active', 'pending', 'invited') AND c.archived_at IS NULL
     ORDER BY c.member_count DESC LIMIT 60`,
  )
    .bind(wallet)
    .all<CommunityRow & { my_role: string; my_status: string }>();
  return results.map((r) => ({ ...toSummary(r), myRole: r.my_role, myStatus: r.my_status }));
}
