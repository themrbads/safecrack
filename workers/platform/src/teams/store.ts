// Owned by workstream: teams. Team rows: lookups, create, edit, history. Rosters and invites are
// in members.ts, scoring in rounds.ts, matches in matches.ts.
import {
  type CreateTeam,
  slugFromName,
  TEAM_LIMITS,
  TEAM_NAME_PROBLEMS,
  TEAM_SLUG_PROBLEMS,
  type TeamColour,
  type TeamEmblem,
  type TeamStatus,
  type TeamSummary,
  type TeamVisibility,
  teamNameKey,
  teamNameProblem,
  teamSlugProblem,
  type UpdateTeam,
} from "@safecrack/shared/teams";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { checkContent, ensureRoom, reportHeld } from "./deps";
import { forgetAccess } from "./policy";

export interface TeamRow {
  id: string;
  slug: string;
  name: string;
  name_key: string;
  tag: string;
  colour: TeamColour;
  emblem: TeamEmblem;
  bio: string;
  visibility: TeamVisibility;
  captain: string;
  created_by: string;
  status: TeamStatus;
  member_count: number;
  created_at: number;
  updated_at: number;
  disbanded_at: number | null;
  removed_at: number | null;
  board_dirty_at: number;
  board_built_at: number;
}

export const TEAM_COLS = `id, slug, name, name_key, tag, colour, emblem, bio, visibility, captain,
  created_by, status, member_count, created_at, updated_at, disbanded_at, removed_at,
  board_dirty_at, board_built_at`;

export const nowSecs = () => Math.floor(Date.now() / 1000);

export function notAvailable(): never {
  throw new ApiException("not_found", "Not available");
}

export function isAdminWallet(env: Pick<Env, "ADMIN_WALLETS">, wallet: string | undefined) {
  if (!wallet) return false;
  return (env.ADMIN_WALLETS ?? "")
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean)
    .includes(wallet);
}

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
export function newTeamId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((b) => ID_ALPHABET[b % ID_ALPHABET.length]).join("");
}

export function teamBySlug(env: Pick<Env, "DB">, slug: string): Promise<TeamRow | null> {
  return env.DB.prepare(`SELECT ${TEAM_COLS} FROM team_teams WHERE slug = ?1`)
    .bind(slug.toLowerCase())
    .first<TeamRow>();
}

export function teamById(env: Pick<Env, "DB">, id: string): Promise<TeamRow | null> {
  return env.DB.prepare(`SELECT ${TEAM_COLS} FROM team_teams WHERE id = ?1`)
    .bind(id)
    .first<TeamRow>();
}

export const toSummary = (row: TeamRow, rank: number | null = null): TeamSummary => ({
  id: row.id,
  slug: row.slug,
  name: row.name,
  tag: row.tag,
  colour: row.colour,
  emblem: row.emblem,
  visibility: row.visibility,
  memberCount: row.member_count,
  rank,
});

/** A live, public team anyone may look at. */
export const isPublicLive = (row: TeamRow) =>
  row.status === "active" && row.visibility === "public" && row.removed_at === null;

// ---------- history ----------

/** `ref` makes an entry once-only (a badge, a match result). */
/** The history INSERT as a statement, so a caller can put it in a batch with other writes. */
export function historyStatement(
  env: Pick<Env, "DB">,
  teamId: string,
  kind: "created" | "match" | "milestone" | "badge" | "disbanded",
  text: string,
  at: number,
  ref?: string,
): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT OR IGNORE INTO team_history (team_id, kind, text, ref, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5)`,
  ).bind(teamId, kind, text.slice(0, 200), ref ?? null, at);
}

export async function addHistory(
  env: Pick<Env, "DB">,
  teamId: string,
  kind: "created" | "match" | "milestone" | "badge" | "disbanded",
  text: string,
  at: number,
  ref?: string,
): Promise<void> {
  await historyStatement(env, teamId, kind, text, at, ref).run();
}

// ---------- text checks ----------

/**
 * Name, tag and bio go through moderation as a profile. `block` refuses; `hold` lets the team be
 * made but private (status held) until a moderator clears it.
 */
async function checkText(
  env: Env,
  wallet: string,
  text: string,
): Promise<{ held: boolean; labels: string[] }> {
  const r = await checkContent(env, { wallet, scope: { kind: "public" }, kind: "profile", text });
  if (r.verdict === "block") {
    throw new ApiException(
      "bad_request",
      "Some of that text isn't allowed here. Try rewording it.",
      {
        labels: r.labels,
      },
    );
  }
  return { held: r.verdict === "hold", labels: r.labels };
}

function checkNameAndSlug(name: string | undefined, slug: string | undefined, admin: boolean) {
  if (name !== undefined) {
    const p = teamNameProblem(name, { admin });
    if (p)
      throw new ApiException("bad_request", TEAM_NAME_PROBLEMS[p], { field: "name", problem: p });
  }
  if (slug !== undefined) {
    const p = teamSlugProblem(slug);
    if (p)
      throw new ApiException("bad_request", TEAM_SLUG_PROBLEMS[p], { field: "slug", problem: p });
  }
}

// ---------- create ----------

const LIVE_OWNED = "status <> 'disbanded'";

/** Friendly limit messages first; the same limits are part of the INSERT so a double submit can't pass. */
export async function checkCreateLimits(env: Env, wallet: string, now: number): Promise<void> {
  if (isAdminWallet(env, wallet)) return;
  const row = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM team_teams WHERE captain = ?1 AND ${LIVE_OWNED}) AS owned,
       (SELECT COUNT(*) FROM team_teams WHERE created_by = ?1 AND created_at > ?2) AS today,
       (SELECT COUNT(*) FROM team_members WHERE wallet = ?1 AND status = 'active') AS joined`,
  )
    .bind(wallet, now - 86_400)
    .first<{ owned: number; today: number; joined: number }>();
  if ((row?.owned ?? 0) >= TEAM_LIMITS.ownedMax) {
    throw new ApiException(
      "forbidden",
      "You already lead a team. Hand it over or disband it first.",
      {
        problem: "owned",
      },
    );
  }
  if ((row?.today ?? 0) >= TEAM_LIMITS.createPerDay) {
    throw new ApiException("rate_limited", "You can start one team a day. Try again tomorrow.", {
      problem: "daily",
    });
  }
  if ((row?.joined ?? 0) >= TEAM_LIMITS.joinedMax) {
    throw new ApiException("forbidden", `You can be on ${TEAM_LIMITS.joinedMax} teams at most.`, {
      problem: "joined",
    });
  }
}

export async function createTeam(
  env: Env,
  wallet: string,
  body: CreateTeam,
  now: number,
): Promise<TeamRow> {
  const admin = isAdminWallet(env, wallet);
  const slug = body.slug || slugFromName(body.name);
  checkNameAndSlug(body.name, slug, admin);
  const text = await checkText(env, wallet, [body.name, body.tag, body.bio].join("\n"));
  const nameKey = teamNameKey(body.name);
  const taken = await env.DB.prepare(
    "SELECT slug, name_key FROM team_teams WHERE slug = ?1 OR name_key = ?2 LIMIT 1",
  )
    .bind(slug, nameKey)
    .first<{ slug: string; name_key: string }>();
  if (taken) {
    throw new ApiException("conflict", "That team name is taken or looks like one that is.", {
      field: taken.slug === slug ? "slug" : "name",
    });
  }
  const id = newTeamId();
  let results: D1Result[];
  try {
    results = await env.DB.batch([
      // The owned, per-day and joined limits are part of the write: two requests at once can't
      // both slip under them (checkCreateLimits only gives the friendly message first).
      env.DB.prepare(
        `INSERT INTO team_teams (id, slug, name, name_key, tag, colour, emblem, bio, visibility,
           captain, created_by, status, member_count, created_at, updated_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?11, 1, ?12, ?12
         WHERE ?13 = 1 OR (
           (SELECT COUNT(*) FROM team_teams WHERE captain = ?10 AND ${LIVE_OWNED}) < ?14
           AND (SELECT COUNT(*) FROM team_teams WHERE created_by = ?10 AND created_at > ?15) < ?16
           AND (SELECT COUNT(*) FROM team_members WHERE wallet = ?10 AND status = 'active') < ?17)`,
      ).bind(
        id,
        slug,
        body.name.trim(),
        nameKey,
        body.tag,
        body.colour,
        body.emblem,
        body.bio,
        text.held ? "private" : body.visibility,
        wallet,
        text.held ? "held" : "active",
        now,
        admin ? 1 : 0,
        TEAM_LIMITS.ownedMax,
        now - 86_400,
        TEAM_LIMITS.createPerDay,
        TEAM_LIMITS.joinedMax,
      ),
      env.DB.prepare(
        `INSERT INTO team_members (team_id, wallet, role, status, joined_at)
         SELECT ?1, ?2, 'captain', 'active', ?3
         WHERE EXISTS (SELECT 1 FROM team_teams WHERE id = ?1)`,
      ).bind(id, wallet, now),
    ]);
  } catch (err) {
    if (String(err).includes("UNIQUE")) {
      throw new ApiException("conflict", "That team name is taken.", { field: "name" });
    }
    throw err;
  }
  if (!results[0]?.meta.changes) {
    throw new ApiException("forbidden", "You can't start a team right now.", { problem: "limits" });
  }
  forgetAccess(id);
  await addHistory(env, id, "created", `${body.name.trim()} was founded`, now, "created");
  await ensureRoom(env, { kind: "team", ref: id, title: body.name.trim() }).catch(() => {});
  if (text.held) {
    await reportHeld(env, {
      kind: "team",
      id,
      scope: { kind: "team", id },
      author: wallet,
      text: [body.name, body.tag, body.bio].join("\n"),
      labels: text.labels,
    }).catch(() => {});
  }
  return (await teamById(env, id)) as TeamRow;
}

// ---------- edit ----------

export async function updateTeam(
  env: Env,
  row: TeamRow,
  wallet: string,
  body: UpdateTeam,
  now: number,
): Promise<TeamRow> {
  const admin = isAdminWallet(env, wallet);
  const next = { ...row, ...body } as TeamRow;
  checkNameAndSlug(body.name, undefined, admin);
  let held = false;
  if (body.name !== undefined || body.tag !== undefined || body.bio !== undefined) {
    const r = await checkText(env, wallet, [next.name, next.tag, next.bio].join("\n"));
    held = r.held;
  }
  const key = teamNameKey(next.name);
  if (body.name !== undefined && key !== row.name_key) {
    const taken = await env.DB.prepare("SELECT 1 FROM team_teams WHERE name_key = ?1 AND id <> ?2")
      .bind(key, row.id)
      .first();
    if (taken) {
      throw new ApiException("conflict", "That team name is taken or looks like one that is.", {
        field: "name",
      });
    }
  }
  try {
    await env.DB.prepare(
      `UPDATE team_teams SET name = ?2, name_key = ?3, tag = ?4, colour = ?5, emblem = ?6, bio = ?7,
         visibility = ?8, status = CASE WHEN ?9 = 1 THEN 'held' ELSE status END, updated_at = ?10
       WHERE id = ?1 AND status <> 'disbanded'`,
    )
      .bind(
        row.id,
        next.name.trim(),
        key,
        next.tag,
        next.colour,
        next.emblem,
        next.bio,
        held ? "private" : next.visibility,
        held ? 1 : 0,
        now,
      )
      .run();
  } catch (err) {
    if (String(err).includes("UNIQUE")) {
      throw new ApiException("conflict", "That team name is taken.", { field: "name" });
    }
    throw err;
  }
  forgetAccess(row.id);
  if (held) {
    await reportHeld(env, {
      kind: "team",
      id: row.id,
      scope: { kind: "team", id: row.id },
      author: wallet,
      text: [next.name, next.tag, next.bio].join("\n"),
      labels: [],
    }).catch(() => {});
  }
  return (await teamById(env, row.id)) as TeamRow;
}

// ---------- moderation takedown ----------

/** The `team` content adapter's removal: hides the team and its board until restored. */
export async function setRemoved(env: Pick<Env, "DB">, id: string, removed: boolean) {
  const now = nowSecs();
  // A taken-down team can't play on: its open matches are cancelled, like a disband does.
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE team_teams SET removed_at = ?2, status = CASE WHEN ?3 = 0 AND status = 'held' THEN 'active' ELSE status END,
         updated_at = ?4 WHERE id = ?1`,
    ).bind(id, removed ? now : null, removed ? 1 : 0, now),
    env.DB.prepare(
      `UPDATE team_matches SET status = 'cancelled', updated_at = ?2
        WHERE ?3 = 1 AND (a_team = ?1 OR b_team = ?1) AND status IN ('proposed', 'accepted', 'live')`,
    ).bind(id, now, removed ? 1 : 0),
  ]);
  forgetAccess(id);
}
