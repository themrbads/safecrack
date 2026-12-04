// Owned by workstream: communities. Community rows: lookups, shapes for the API, create, edit.
import {
  COMMUNITY_LIMITS,
  type CommunitySummary,
  type CommunityTag,
  type CreateCommunity,
  NAME_PROBLEMS,
  nameProblem,
  SLUG_PROBLEMS,
  skeleton,
  slugProblem,
  type UpdateCommunity,
} from "@safecrack/shared/communities";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { checkContent, NOT_AVAILABLE_TEXT } from "./deps";
import { forgetAccess } from "./policy";

export interface CommunityRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  image: string | null;
  visibility: "public" | "private";
  join_mode: "open" | "request" | "invite";
  tags: string;
  kind: "starter" | "player" | "creator";
  verified_creator: number;
  owner: string;
  rules: string;
  rules_version: number;
  member_count: number;
  pending_count: number;
  created_at: number;
  updated_at: number;
  last_active_at: number;
  archived_at: number | null;
  removed_at: number | null;
  removed_by: string | null;
}

export const COMMUNITY_COLS = `id, slug, name, description, image, visibility, join_mode, tags, kind,
  verified_creator, owner, rules, rules_version, member_count, pending_count, created_at,
  updated_at, last_active_at, archived_at, removed_at, removed_by`;

/** The wallet that owns the starter communities (the System Program address, not a real key). */
export const SYSTEM_OWNER = "11111111111111111111111111111111";

export const nowSecs = () => Math.floor(Date.now() / 1000);

export function parseJsonArray<T = string>(text: string | null | undefined): T[] {
  try {
    const v = JSON.parse(text ?? "[]");
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

export function isAdminWallet(
  env: Pick<Env, "ADMIN_WALLETS">,
  wallet: string | undefined,
): boolean {
  if (!wallet) return false;
  return (env.ADMIN_WALLETS ?? "")
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean)
    .includes(wallet);
}

export function toSummary(row: CommunityRow): CommunitySummary {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    image: row.image,
    visibility: row.visibility,
    joinMode: row.join_mode,
    tags: parseJsonArray<CommunityTag>(row.tags),
    kind: row.kind,
    verifiedCreator: row.verified_creator === 1,
    memberCount: row.member_count,
  };
}

export async function communityBySlug(
  env: Pick<Env, "DB">,
  slug: string,
): Promise<CommunityRow | null> {
  return env.DB.prepare(`SELECT ${COMMUNITY_COLS} FROM communities WHERE slug = ?1`)
    .bind(slug.toLowerCase())
    .first<CommunityRow>();
}

export async function communityById(
  env: Pick<Env, "DB">,
  id: string,
): Promise<CommunityRow | null> {
  return env.DB.prepare(`SELECT ${COMMUNITY_COLS} FROM communities WHERE id = ?1`)
    .bind(id)
    .first<CommunityRow>();
}

/** Throws the same "Not available" 404 for a missing community and one the viewer can't see. */
export function notAvailable(): never {
  throw new ApiException("not_found", NOT_AVAILABLE_TEXT);
}

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
/** 10 random lowercase letters and digits (no "--", so event room refs stay unambiguous). */
export function newCommunityId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((b) => ID_ALPHABET[b % ID_ALPHABET.length]).join("");
}

function checkNameAndSlug(name: string | undefined, slug: string | undefined, admin: boolean) {
  if (slug !== undefined) {
    const p = slugProblem(slug, { admin });
    if (p) throw new ApiException("bad_request", SLUG_PROBLEMS[p], { field: "slug", problem: p });
  }
  if (name !== undefined) {
    const p = nameProblem(name, { admin });
    if (p) throw new ApiException("bad_request", NAME_PROBLEMS[p], { field: "name", problem: p });
  }
}

async function checkText(env: Env, wallet: string, id: string, text: string) {
  const r = await checkContent(env, {
    wallet,
    scope: { kind: "community", id },
    kind: "community",
    text,
  });
  if (r.verdict !== "allow") {
    throw new ApiException(
      "bad_request",
      "Some of that text isn't allowed here. Try rewording it.",
      {
        labels: r.labels,
      },
    );
  }
}

/**
 * Create limits (ADR 0018): signed in for 24 h, at least one indexed ticket, at most 3 owned and
 * 1 created a day, at most 20 joined. Returns whether this is the wallet's first community (the
 * route asks for Turnstile then). Admins skip the limits.
 */
export async function checkCreateLimits(
  env: Env,
  wallet: string,
  now: number,
): Promise<{ first: boolean }> {
  const row = await env.DB.prepare(
    `SELECT
       (SELECT created_at FROM players WHERE wallet = ?1) AS signed_up,
       (SELECT 1 FROM tickets WHERE owner = ?1 LIMIT 1) AS has_ticket,
       (SELECT COUNT(*) FROM communities WHERE owner = ?1 AND ${OWNED}) AS owned,
       (SELECT COUNT(*) FROM communities WHERE owner = ?1) AS ever,
       (SELECT COUNT(*) FROM communities WHERE owner = ?1 AND created_at > ?2) AS today,
       (SELECT COUNT(*) FROM community_members WHERE wallet = ?1 AND status = 'active') AS joined`,
  )
    .bind(wallet, now - 86_400)
    .first<{
      signed_up: number | null;
      has_ticket: number | null;
      owned: number;
      ever: number;
      today: number;
      joined: number;
    }>();
  const r = row ?? { signed_up: null, has_ticket: null, owned: 0, ever: 0, today: 0, joined: 0 };
  if (isAdminWallet(env, wallet)) return { first: false };
  const limit = (problem: string, message: string): never => {
    throw new ApiException("forbidden", message, { problem });
  };
  if (r.signed_up === null || now - r.signed_up < COMMUNITY_LIMITS.creatorMinAgeSecs) {
    limit("age", "You can start a community 24 hours after your first sign-in.");
  }
  if (!r.has_ticket) limit("ticket", "Play at least one ticket before starting a community.");
  if (r.owned >= COMMUNITY_LIMITS.ownedMax) {
    limit("owned", `You already run ${COMMUNITY_LIMITS.ownedMax} communities.`);
  }
  if (r.today >= COMMUNITY_LIMITS.createsPerDay) {
    limit("daily", "You started a community today. Try again tomorrow.");
  }
  if (r.joined >= COMMUNITY_LIMITS.joinedMax) {
    limit("joined", `You are in ${COMMUNITY_LIMITS.joinedMax} communities. Leave one first.`);
  }
  return { first: r.ever === 0 };
}

export async function createCommunity(
  env: Env,
  wallet: string,
  body: CreateCommunity,
  now: number,
): Promise<CommunityRow> {
  const admin = isAdminWallet(env, wallet);
  checkNameAndSlug(body.name, body.slug, admin);
  const id = newCommunityId();
  await checkText(env, wallet, id, [body.name, body.description, ...body.rules].join("\n"));
  const key = skeleton(body.slug);
  const taken = await env.DB.prepare(
    "SELECT 1 FROM communities WHERE slug = ?1 OR slug_key = ?2 LIMIT 1",
  )
    .bind(body.slug, key)
    .first();
  if (taken) {
    throw new ApiException("conflict", "That address is taken or looks like one that is.", {
      field: "slug",
    });
  }
  let results: D1Result[];
  try {
    results = await env.DB.batch([
      // The 3-owned and 1-a-day limits are part of the write, so two requests at once can't
      // both slip under them (checkCreateLimits only gives the friendly message first).
      env.DB.prepare(
        `INSERT INTO communities (id, slug, slug_key, name, description, image, visibility,
           join_mode, tags, kind, owner, rules, member_count, created_at, updated_at,
           last_active_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'player', ?10, ?11, 1, ?12, ?12, ?12
         WHERE ?13 = 1 OR (
           (SELECT COUNT(*) FROM communities WHERE owner = ?10 AND ${OWNED}) < ?14
           AND (SELECT COUNT(*) FROM communities WHERE owner = ?10 AND created_at > ?15) < ?16)`,
      ).bind(
        id,
        body.slug,
        key,
        body.name.trim(),
        body.description,
        body.image ?? "crest-0",
        body.visibility,
        body.joinMode,
        JSON.stringify([...new Set(body.tags)]),
        wallet,
        JSON.stringify(body.rules),
        now,
        admin ? 1 : 0,
        COMMUNITY_LIMITS.ownedMax,
        now - 86_400,
        COMMUNITY_LIMITS.createsPerDay,
      ),
      env.DB.prepare(
        `INSERT INTO community_members (community_id, wallet, role, status, joined_at, updated_at,
           notify_pref, rules_accepted)
         SELECT ?1, ?2, 'owner', 'active', ?3, ?3, 'all', 1
         WHERE EXISTS (SELECT 1 FROM communities WHERE id = ?1)`,
      ).bind(id, wallet, now),
    ]);
  } catch (err) {
    if (String(err).includes("UNIQUE")) {
      throw new ApiException("conflict", "That address is taken.", { field: "slug" });
    }
    throw err;
  }
  if (!results[0]?.meta.changes) {
    throw new ApiException("forbidden", "You can't start another community right now.", {
      problem: "owned",
    });
  }
  forgetAccess(id);
  return (await communityById(env, id)) as CommunityRow;
}

export async function updateCommunity(
  env: Env,
  wallet: string,
  row: CommunityRow,
  body: UpdateCommunity,
  now: number,
): Promise<void> {
  const admin = isAdminWallet(env, wallet);
  checkNameAndSlug(body.name, undefined, admin);
  if (body.name !== undefined || body.description !== undefined) {
    await checkText(env, wallet, row.id, [body.name ?? "", body.description ?? ""].join("\n"));
  }
  await env.DB.prepare(
    `UPDATE communities SET
       name = COALESCE(?2, name), description = COALESCE(?3, description),
       image = COALESCE(?4, image), visibility = COALESCE(?5, visibility),
       join_mode = COALESCE(?6, join_mode), tags = COALESCE(?7, tags), updated_at = ?8
     WHERE id = ?1`,
  )
    .bind(
      row.id,
      body.name?.trim() ?? null,
      body.description ?? null,
      body.image ?? null,
      body.visibility ?? null,
      body.joinMode ?? null,
      body.tags ? JSON.stringify([...new Set(body.tags)]) : null,
      now,
    )
    .run();
  if (body.visibility === "private" && row.visibility !== "private") await dropBoard(env, row.id);
  forgetAccess(row.id);
}

export async function setRules(
  env: Env,
  wallet: string,
  row: CommunityRow,
  rules: string[],
  now: number,
): Promise<number> {
  await checkText(env, wallet, row.id, rules.join("\n"));
  const r = await env.DB.prepare(
    `UPDATE communities SET rules = ?2, rules_version = rules_version + 1, updated_at = ?3
     WHERE id = ?1 RETURNING rules_version`,
  )
    .bind(row.id, JSON.stringify(rules), now)
    .first<{ rules_version: number }>();
  return r?.rules_version ?? row.rules_version + 1;
}

/** Counts toward the 3-owned limit: live communities, and anything moderation took down. */
export const OWNED = "(archived_at IS NULL OR removed_at IS NOT NULL)";

/**
 * A community that stops being public, or goes away, must not leave a readable board behind:
 * drop its rows (the feeder rebuilds them if it becomes public and live again).
 */
export async function dropBoard(env: Pick<Env, "DB">, id: string): Promise<void> {
  const scope = `community:${id}`;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM board_entries WHERE scope = ?1").bind(scope),
    env.DB.prepare("DELETE FROM board_meta WHERE scope = ?1").bind(scope),
    env.DB.prepare(
      "UPDATE community_stats SET board_rebuilt_at = NULL WHERE community_id = ?1",
    ).bind(id),
  ]);
}

/** The owner archives or restores their community. A moderation takedown stays down. */
export async function setArchived(env: Pick<Env, "DB">, c: CommunityRow, archived: boolean) {
  if (c.removed_at !== null) {
    throw new ApiException("forbidden", "Moderation removed this community.");
  }
  const now = nowSecs();
  const r = await env.DB.prepare(
    archived
      ? `UPDATE communities SET archived_at = COALESCE(archived_at, ?2), updated_at = ?2
         WHERE id = ?1 AND removed_at IS NULL`
      : // Restoring needs room under the limit, so archive and restore can't dodge it.
        `UPDATE communities SET archived_at = NULL, updated_at = ?2
         WHERE id = ?1 AND removed_at IS NULL
           AND (SELECT COUNT(*) FROM communities o WHERE o.owner = communities.owner
                  AND o.id != communities.id AND (o.archived_at IS NULL OR o.removed_at IS NOT NULL))
               < ?3`,
  )
    .bind(...(archived ? [c.id, now] : [c.id, now, COMMUNITY_LIMITS.ownedMax]))
    .run();
  if (!archived && !r.meta.changes && c.archived_at !== null) {
    throw new ApiException("conflict", `You already run ${COMMUNITY_LIMITS.ownedMax} communities.`);
  }
  if (archived) await dropBoard(env, c.id);
  forgetAccess(c.id);
}

/** Moderation's takedown and its undo (the content adapter). Only this path clears removed_at. */
export async function setRemoved(env: Pick<Env, "DB">, id: string, removed: boolean) {
  const now = nowSecs();
  await env.DB.prepare(
    removed
      ? // remember_archived keeps the owner's own archive, if there was one, across the takedown
        `UPDATE communities SET removed_at = COALESCE(removed_at, ?2), removed_by = 'moderation',
           takedown_archived = CASE WHEN removed_at IS NULL THEN (archived_at IS NOT NULL) ELSE takedown_archived END,
           archived_at = COALESCE(archived_at, ?2), updated_at = ?2 WHERE id = ?1`
      : `UPDATE communities SET removed_at = NULL, removed_by = NULL,
           archived_at = CASE WHEN takedown_archived = 1 THEN archived_at ELSE NULL END,
           takedown_archived = 0, updated_at = ?2 WHERE id = ?1`,
  )
    .bind(id, now)
    .run();
  if (removed) await dropBoard(env, id);
  forgetAccess(id);
}
