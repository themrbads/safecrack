// Owned by workstream: teams. /api/v1/teams/*. Off-chain and no money (ADR 0033).
// Flag: anything but FEATURE_TEAMS=on turns every route here into a 404. Reads take an optional
// session; writes require one. Team pages never carry a wallet: a member is a profile card, and
// the opaque `ref` (only for captain and officers) is how a member is picked for management.
import {
  canDo,
  type TeamAction,
  type TeamBoardRow,
  type TeamInviteView,
  type TeamManageView,
  type TeamMemberView,
  type TeamPage,
  type TeamRole,
  type TeamsMine,
  TEAM_LIMITS,
  zAnswerMatch,
  zCreateLink,
  zCreateTeam,
  zInviteHandle,
  zJoinCode,
  zMemberRef,
  zProposeMatch,
  zSetRole,
  zUpdateTeam,
} from "@safecrack/shared/teams";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/session";
import { viewerOf } from "../communities/viewer";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { rateLimit } from "../lib/rate-limit";
import { jsonBody, queryParams } from "../lib/validate";
import { getProfileCards } from "../profiles/cards";
import "../teams";
import { memberRef, resolveMember } from "../teams/deps";
import {
  answerMatch,
  matchById,
  type MatchRow,
  matchesOf,
  matchView,
  progressOf,
  proposeMatch,
} from "../teams/matches";
import {
  activeRoster,
  createLink,
  disbandTeam,
  inviteHandle,
  invitesFor,
  invitesToday,
  joinTeam,
  leaveTeam,
  membershipOf,
  openInvites,
  removeMember,
  revokeInvite,
  setRole,
  transferCaptain,
} from "../teams/members";
import { canReadPage, teamAccess } from "../teams/policy";
import { rankOf, statsFor, statsView, topTeams } from "../teams/rounds";
import {
  checkCreateLimits,
  createTeam,
  isPublicLive,
  notAvailable,
  nowSecs,
  TEAM_COLS,
  type TeamRow,
  teamById,
  teamBySlug,
  toSummary,
  updateTeam,
} from "../teams/store";

export const teams = new Hono<AppBindings>();
type C = Context<AppBindings>;

const flag: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (c.env.FEATURE_TEAMS !== "on") throw new ApiException("not_found", "Route not found");
  await next();
};
teams.use("/teams", flag);
teams.use("/teams/*", flag);

const me = (c: C) => c.get("wallet") as string;
const ip = (c: C) => c.req.header("cf-connecting-ip") ?? "local";
const doc = (
  method: "get" | "post" | "patch" | "delete",
  path: string,
  summary: string,
  extra: { body?: z.ZodType; query?: z.ZodObject; auth?: boolean } = {},
) => describeRoute({ method, path: `/api/v1${path}`, summary, tags: ["teams"], ...extra });

async function load(c: C): Promise<TeamRow> {
  const row = await teamBySlug(c.env, c.req.param("slug") ?? "");
  if (!row || row.status === "disbanded") notAvailable();
  return row;
}

/** The signed-in wallet's role on the team, and the 404 / 403 every management route shares. */
async function requireAction(c: C, row: TeamRow, action: TeamAction): Promise<TeamRole> {
  if (row.removed_at !== null || row.status === "disbanded") notAvailable();
  const m = await membershipOf(c.env, row.id, me(c));
  const role = m?.status === "active" ? m.role : null;
  if (!role) notAvailable();
  if (!canDo(role, action))
    throw new ApiException("forbidden", "Only the team's captain or officers can do that.");
  return role;
}

async function teamsByIds(c: C, ids: readonly string[]): Promise<Map<string, TeamRow>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const marks = unique.map((_, i) => `?${i + 1}`).join(",");
  const r = await c.env.DB.prepare(`SELECT ${TEAM_COLS} FROM team_teams WHERE id IN (${marks})`)
    .bind(...unique)
    .all<TeamRow>();
  return new Map(r.results.map((t) => [t.id, t]));
}

/** A card for a team page: no wallet field, and no link that has the wallet in it. */
const noWallet = <T extends { wallet: string | null; href: string | null }>(
  card: T,
): Omit<T, "wallet"> => {
  const { wallet, ...rest } = card;
  return { ...rest, href: wallet && card.href?.includes(wallet) ? null : card.href };
};

// ---------- directory and board ----------

const zDirectory = z.object({
  q: z.string().trim().max(32).optional(),
  page: z.coerce.number().int().min(0).max(200).default(0),
});
doc("get", "/teams", "Public team directory", { query: zDirectory });
teams.get("/teams", queryParams(zDirectory), async (c) => {
  const q = c.req.valid("query");
  await rateLimit(c.env, `teams:dir:${ip(c)}`, 60, 60);
  const like = q.q ? `%${q.q.replace(/[%_]/g, "")}%` : null;
  const r = await c.env.DB.prepare(
    `SELECT ${TEAM_COLS} FROM team_teams
      WHERE status = 'active' AND visibility = 'public' AND removed_at IS NULL
        AND (?1 IS NULL OR name LIKE ?1 OR tag LIKE ?1 OR slug LIKE ?1)
      ORDER BY member_count DESC, created_at DESC, id LIMIT ?2 OFFSET ?3`,
  )
    .bind(like, 31, q.page * 30)
    .all<TeamRow>();
  c.header("cache-control", `public, max-age=${TEAM_LIMITS.cacheSecs}`);
  return c.json({
    teams: r.results.slice(0, 30).map((t) => toSummary(t)),
    hasMore: r.results.length > 30,
  });
});

const zWin = z.object({ win: z.enum(["7d", "all"]).default("7d") });
doc("get", "/teams/leaderboard", "Team leaderboard: top 50 public teams by accuracy", {
  query: zWin,
});
teams.get("/teams/leaderboard", queryParams(zWin), async (c) => {
  const { win } = c.req.valid("query");
  await rateLimit(c.env, `teams:board:${ip(c)}`, 60, 60);
  const top = await topTeams(c.env, win);
  const rows = await teamsByIds(
    c,
    top.map((t) => t.team_id),
  );
  const out: TeamBoardRow[] = top.flatMap((s, i) => {
    const t = rows.get(s.team_id);
    if (!t) return [];
    return [
      {
        team: toSummary(t, i + 1),
        stats: statsView({ ...s, win }, t.member_count),
      },
    ];
  });
  c.header("cache-control", `public, max-age=${TEAM_LIMITS.cacheSecs}`);
  return c.json({ win, rows: out });
});

doc("get", "/teams/mine", "Your teams and the invites waiting for you", { auth: true });
teams.get("/teams/mine", requireSession, async (c) => {
  const now = nowSecs();
  const [mine, invites] = await Promise.all([
    c.env.DB.prepare(
      `SELECT t.id AS id, m.role AS role FROM team_members m
         JOIN team_teams t ON t.id = m.team_id AND t.status <> 'disbanded' AND t.removed_at IS NULL
        WHERE m.wallet = ?1 AND m.status = 'active' ORDER BY m.joined_at LIMIT 10`,
    )
      .bind(me(c))
      .all<{ id: string; role: TeamRole }>(),
    invitesFor(c.env, me(c), now),
  ]);
  const rows = await teamsByIds(c, [
    ...mine.results.map((m) => m.id),
    ...invites.map((i) => i.team_id),
  ]);
  const body: TeamsMine = {
    teams: mine.results.flatMap((m) => {
      const t = rows.get(m.id);
      return t ? [{ team: toSummary(t), role: m.role }] : [];
    }),
    invites: invites.flatMap((i) => {
      const t = rows.get(i.team_id);
      return t ? [{ id: i.id, team: toSummary(t), expiresAt: i.expires_at }] : [];
    }),
  };
  c.header("cache-control", "private, no-store");
  return c.json(body);
});

// ---------- create, read, edit ----------

doc("post", "/teams", "Start a team (one a day, one led per player)", {
  body: zCreateTeam,
  auth: true,
});
teams.post("/teams", requireSession, jsonBody(zCreateTeam), async (c) => {
  const now = nowSecs();
  await rateLimit(c.env, `teams:create:${me(c)}`, 5, 3600);
  await checkCreateLimits(c.env, me(c), now);
  const row = await createTeam(c.env, me(c), c.req.valid("json"), now);
  return c.json({ team: toSummary(row) }, 201);
});

/** Roster as profile cards without wallets; refs only for those who may manage. */
async function memberViews(
  c: C,
  row: TeamRow,
  viewer: string | null,
  withRefs: boolean,
): Promise<TeamMemberView[]> {
  const roster = await activeRoster(c.env, row.id);
  const cards = await getProfileCards(
    c.env,
    roster.map((m) => m.wallet),
    viewer ?? undefined,
  );
  return Promise.all(
    roster.map(async (m) => {
      const card = cards.get(m.wallet);
      return {
        ref: withRefs ? await memberRef(c.env, row.id, m.wallet) : "",
        role: m.role,
        joinedAt: m.joined_at,
        card: noWallet(card as NonNullable<typeof card>),
        you: m.wallet === viewer,
      };
    }),
  );
}

doc("get", "/teams/:slug", "A team page: stats, roster, history");
teams.get("/teams/:slug", async (c) => {
  await rateLimit(c.env, `teams:page:${ip(c)}`, 120, 60);
  const row = await teamBySlug(c.env, c.req.param("slug") ?? "");
  if (!row) notAvailable();
  const viewer = await viewerOf(c);
  const access = await teamAccess(c.env, row.id, viewer, { fresh: true });
  if (!canReadPage(access)) notAvailable();
  const role = access.role;
  const [stats, rankAll, history, members] = await Promise.all([
    statsFor(c.env, row.id),
    rankOf(c.env, row.id, "all"),
    c.env.DB.prepare(
      "SELECT id, kind, text, created_at FROM team_history WHERE team_id = ?1 ORDER BY id DESC LIMIT 30",
    )
      .bind(row.id)
      .all<{
        id: number;
        kind: TeamPage["history"][number]["kind"];
        text: string;
        created_at: number;
      }>(),
    memberViews(c, row, viewer, role === "captain" || role === "officer"),
  ]);
  const body: TeamPage = {
    team: {
      ...toSummary(row, rankAll),
      bio: row.bio,
      createdAt: row.created_at,
      status: row.status,
    },
    viewerRole: role,
    stats: {
      week: statsView(stats["7d"], row.member_count),
      all: statsView(stats.all, row.member_count),
    },
    members,
    history: history.results.map((h) => ({
      id: h.id,
      kind: h.kind,
      text: h.text,
      at: h.created_at,
    })),
  };
  // Only a public page for a signed-out visitor may be shared by caches.
  c.header(
    "cache-control",
    !viewer && isPublicLive(row) ? `public, max-age=${TEAM_LIMITS.cacheSecs}` : "private, no-store",
  );
  return c.json(body);
});

doc("patch", "/teams/:slug", "Edit name, tag, colour, emblem, bio, visibility (captain)", {
  body: zUpdateTeam,
  auth: true,
});
teams.patch("/teams/:slug", requireSession, jsonBody(zUpdateTeam), async (c) => {
  const row = await load(c);
  await requireAction(c, row, "edit");
  await rateLimit(c.env, `teams:edit:${me(c)}`, 20, 3600);
  const next = await updateTeam(c.env, row, me(c), c.req.valid("json"), nowSecs());
  return c.json({ team: toSummary(next) });
});

// ---------- joining and leaving ----------

doc("post", "/teams/:slug/join", "Join with an invite link code, or accept a handle invite", {
  body: zJoinCode.partial(),
  auth: true,
});
teams.post("/teams/:slug/join", requireSession, jsonBody(zJoinCode.partial()), async (c) => {
  const row = await teamBySlug(c.env, c.req.param("slug") ?? "");
  if (!row) notAvailable();
  await rateLimit(c.env, `teams:join:${me(c)}`, 30, 3600);
  const r = await joinTeam(c.env, c.executionCtx, row, me(c), c.req.valid("json").code, nowSecs());
  return c.json({ ok: true, role: r.role });
});

doc("post", "/teams/:slug/leave", "Leave the team (the captain hands it over first)", {
  auth: true,
});
teams.post("/teams/:slug/leave", requireSession, async (c) => {
  const row = await load(c);
  await rateLimit(c.env, `teams:leave:${me(c)}`, 30, 3600);
  await leaveTeam(c.env, c.executionCtx, row, me(c), nowSecs());
  return c.json({ ok: true });
});

doc("post", "/teams/:slug/disband", "Disband the team (captain)", { auth: true });
teams.post("/teams/:slug/disband", requireSession, async (c) => {
  const row = await load(c);
  await requireAction(c, row, "disband");
  await disbandTeam(c.env, c.executionCtx, row, nowSecs());
  return c.json({ ok: true });
});

doc("post", "/teams/:slug/transfer", "Hand the captaincy to a member (captain)", {
  body: zMemberRef,
  auth: true,
});
teams.post("/teams/:slug/transfer", requireSession, jsonBody(zMemberRef), async (c) => {
  const row = await load(c);
  await requireAction(c, row, "transfer");
  const target = await resolveMember(c.env, row.id, c.req.valid("json").ref);
  if (!target) throw new ApiException("forbidden", "Pick a player on the team.");
  await transferCaptain(c.env, c.executionCtx, row, me(c), target, nowSecs());
  return c.json({ ok: true });
});

// ---------- management ----------

doc("get", "/teams/:slug/manage", "Roster with member refs, and open invites (captain, officer)", {
  auth: true,
});
teams.get("/teams/:slug/manage", requireSession, async (c) => {
  const row = await load(c);
  await requireAction(c, row, "invite");
  const now = nowSecs();
  const [invites, roster, today] = await Promise.all([
    openInvites(c.env, row.id, now),
    memberViews(c, row, me(c), true),
    invitesToday(c.env, row.id, now),
  ]);
  const cards = await getProfileCards(
    c.env,
    invites.flatMap((i) => (i.wallet ? [i.wallet] : [])),
    me(c),
  );
  const views: TeamInviteView[] = invites.map((i) => {
    const card = i.wallet ? cards.get(i.wallet) : undefined;
    return {
      id: i.id,
      kind: i.code ? "link" : "handle",
      card: card ? noWallet(card) : null,
      code: i.code,
      uses: i.uses,
      maxUses: i.max_uses,
      expiresAt: i.expires_at,
    };
  });
  const body: TeamManageView = {
    invites: views,
    invitesLeftToday: Math.max(0, TEAM_LIMITS.invitesPerDay - today),
    roster,
  };
  c.header("cache-control", "private, no-store");
  return c.json(body);
});

doc("post", "/teams/:slug/invites", "Invite a player by handle (captain, officer)", {
  body: zInviteHandle,
  auth: true,
});
teams.post("/teams/:slug/invites", requireSession, jsonBody(zInviteHandle), async (c) => {
  const row = await load(c);
  await requireAction(c, row, "invite");
  await rateLimit(c.env, `teams:invite:${me(c)}`, 30, 3600);
  const r = await inviteHandle(
    c.env,
    c.executionCtx,
    row,
    me(c),
    c.req.valid("json").handle,
    nowSecs(),
  );
  return c.json(r);
});

doc("post", "/teams/:slug/links", "Make an invite link code (captain, officer)", {
  body: zCreateLink,
  auth: true,
});
teams.post("/teams/:slug/links", requireSession, jsonBody(zCreateLink), async (c) => {
  const row = await load(c);
  await requireAction(c, row, "invite");
  await rateLimit(c.env, `teams:link:${me(c)}`, 20, 3600);
  const inv = await createLink(c.env, row, me(c), c.req.valid("json").maxUses, nowSecs());
  const view: TeamInviteView = {
    id: inv.id,
    kind: "link",
    card: null,
    code: inv.code,
    uses: inv.uses,
    maxUses: inv.max_uses,
    expiresAt: inv.expires_at,
  };
  return c.json({ invite: view }, 201);
});

doc("delete", "/teams/:slug/invites/:id", "Cancel an open invite (captain, officer)", {
  auth: true,
});
teams.delete("/teams/:slug/invites/:id", requireSession, async (c) => {
  const row = await load(c);
  await requireAction(c, row, "invite");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) throw new ApiException("bad_request", "Bad invite");
  await revokeInvite(c.env, row.id, id, nowSecs());
  return c.json({ ok: true });
});

doc("post", "/teams/:slug/members/remove", "Remove a member (captain: anyone; officer: members)", {
  body: zMemberRef,
  auth: true,
});
teams.post("/teams/:slug/members/remove", requireSession, jsonBody(zMemberRef), async (c) => {
  const row = await load(c);
  await requireAction(c, row, "remove_member");
  const target = await resolveMember(c.env, row.id, c.req.valid("json").ref);
  if (!target) throw new ApiException("forbidden", "You can't remove that player.");
  await removeMember(c.env, c.executionCtx, row, me(c), target, nowSecs());
  return c.json({ ok: true });
});

doc(
  "post",
  "/teams/:slug/members/role",
  "Make a member an officer, or an officer a member (captain)",
  {
    body: zSetRole,
    auth: true,
  },
);
teams.post("/teams/:slug/members/role", requireSession, jsonBody(zSetRole), async (c) => {
  const row = await load(c);
  await requireAction(c, row, "set_role");
  const { ref, role } = c.req.valid("json");
  const target = await resolveMember(c.env, row.id, ref);
  if (!target) throw new ApiException("forbidden", "You can't change that player's role.");
  await setRole(c.env, row, me(c), target, role, nowSecs());
  return c.json({ ok: true });
});

// ---------- matches ----------

/** Members of either team see everything; others only finished matches of public teams. */
async function canSeeMatch(c: C, m: MatchRow, a: TeamRow, b: TeamRow, viewer: string | null) {
  if (viewer) {
    const [x, y] = await Promise.all([
      membershipOf(c.env, a.id, viewer),
      membershipOf(c.env, b.id, viewer),
    ]);
    if (x?.status === "active" || y?.status === "active") return true;
  }
  return m.status === "final" && isPublicLive(a) && isPublicLive(b);
}

doc("get", "/teams/:slug/matches", "Matches of a team: your own, or the public finals");
teams.get("/teams/:slug/matches", async (c) => {
  const row = await teamBySlug(c.env, c.req.param("slug") ?? "");
  if (!row || row.status === "disbanded") notAvailable();
  const viewer = await viewerOf(c);
  if (!canReadPage(await teamAccess(c.env, row.id, viewer, { fresh: true }))) notAvailable();
  const list = await matchesOf(c.env, row.id);
  const byId = await teamsByIds(
    c,
    list.flatMap((m) => [m.a_team, m.b_team]),
  );
  const out = [];
  for (const m of list) {
    const a = byId.get(m.a_team);
    const b = byId.get(m.b_team);
    if (a && b && (await canSeeMatch(c, m, a, b, viewer))) out.push(matchView(m, a, b));
  }
  c.header("cache-control", "private, no-store");
  return c.json({ matches: out });
});

doc("post", "/teams/:slug/matches", "Propose a match to another team (captain)", {
  body: zProposeMatch,
  auth: true,
});
teams.post("/teams/:slug/matches", requireSession, jsonBody(zProposeMatch), async (c) => {
  const row = await load(c);
  await requireAction(c, row, "match");
  await rateLimit(c.env, `teams:match:${me(c)}`, 10, 3600);
  const m = await proposeMatch(c.env, c.executionCtx, row, me(c), c.req.valid("json"), nowSecs());
  const b = (await teamById(c.env, m.b_team)) as TeamRow;
  return c.json({ match: matchView(m, row, b) }, 201);
});

async function loadMatch(c: C, row: TeamRow) {
  const m = await matchById(c.env, c.req.param("id") ?? "");
  if (!m || (m.a_team !== row.id && m.b_team !== row.id)) notAvailable();
  const [a, b] = await Promise.all([teamById(c.env, m.a_team), teamById(c.env, m.b_team)]);
  if (!a || !b) notAvailable();
  return { m, a, b };
}

doc("post", "/teams/:slug/matches/:id/answer", "Accept or decline a match (the other captain)", {
  body: zAnswerMatch,
  auth: true,
});
teams.post("/teams/:slug/matches/:id/answer", requireSession, jsonBody(zAnswerMatch), async (c) => {
  const row = await load(c);
  await requireAction(c, row, "match");
  const { m } = await loadMatch(c, row);
  if (m.b_team !== row.id) notAvailable();
  const next = await answerMatch(
    c.env,
    c.executionCtx,
    m,
    me(c),
    c.req.valid("json").accept,
    nowSecs(),
  );
  const [a, b] = await Promise.all([teamById(c.env, next.a_team), teamById(c.env, next.b_team)]);
  return c.json({ match: matchView(next, a as TeamRow, b as TeamRow) });
});

doc("get", "/teams/:slug/matches/:id", "One match, round by round");
teams.get("/teams/:slug/matches/:id", async (c) => {
  const row = await teamBySlug(c.env, c.req.param("slug") ?? "");
  if (!row || row.status === "disbanded") notAvailable();
  const viewer = await viewerOf(c);
  const { m, a, b } = await loadMatch(c, row);
  if (!(await canSeeMatch(c, m, a, b, viewer))) notAvailable();
  const live = m.status === "live" || m.status === "final";
  const p = live ? await progressOf(c.env, m) : null;
  const shown = p ? { ...m, a_milli: p.aMilli, b_milli: p.bMilli, rounds_done: p.roundsDone } : m;
  c.header("cache-control", "private, no-store");
  return c.json({ match: matchView(m.status === "live" ? shown : m, a, b, p?.perRound ?? []) });
});
