// Owned by workstream: communities. /api/v1/communities/* and /api/v1/discover/communities.
// Flag: anything but FEATURE_COMMUNITIES=on turns every route here into a 404 (the contract helpers in
// src/communities/policy.ts keep working). Reads take an optional session; writes require one.
// Private communities show outsiders only their card (name, description, join button).
import {
  actionsFor,
  type CommunityAction,
  type CommunityPage,
  type CommunityRole,
  type CommunityStats,
  canDo,
  communityScopeKey,
  zAcceptRules,
  zAnnounce,
  zCreateCommunity,
  zCreateEvent,
  zCreateInvite,
  zDirectInvite,
  zDiscoverQuery,
  zInterests,
  zJoinBody,
  zMyMembership,
  zRequestsBody,
  zRoleBody,
  zRulesBody,
  zUpdateCommunity,
  zWalletBody,
  COMMUNITY_LIMITS,
} from "@safecrack/shared/communities";
import { handleKey } from "@safecrack/shared/handles";
import type { ProfileCard } from "@safecrack/shared";
import { isAddress } from "@solana/kit";
import { and, eq, gt } from "drizzle-orm";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { hashToken, requireSession, SESSION_COOKIE } from "../auth/session";
import "../communities";
import {
  assertAllowed,
  blockedSet,
  canPostIn,
  checkContent,
  getProfileCards,
  roomIdFor,
  walletForHandle,
} from "../communities/deps";
import { viewerOf } from "../communities/viewer";
import { discover, interestTags, myCommunities, setInterestTags } from "../communities/discovery";
import {
  announce,
  cancelEvent,
  createEvent,
  listAnnouncements,
  listEvents,
  setRsvp,
} from "../communities/events";
import {
  acceptTransfer,
  ban,
  cancelTransfer,
  createInvite,
  decideRequests,
  inviteWallet,
  join,
  leave,
  type MemberRow,
  membershipOf,
  offerTransfer,
  pendingTransfer,
  setRole,
  unban,
} from "../communities/membership";
import { canReadAccess, communityAccess, communityPolicy } from "../communities/policy";
import { memberRef, resolveMember, resolveMembers } from "../communities/refs";
import { tableExists } from "../communities/stats";
import {
  type CommunityRow,
  checkCreateLimits,
  communityBySlug,
  createCommunity,
  isAdminWallet,
  notAvailable,
  nowSecs,
  parseJsonArray,
  SYSTEM_OWNER,
  setArchived,
  setRules,
  toSummary,
  updateCommunity,
} from "../communities/store";
import { getDb, schema } from "../lib/db";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { rateLimit } from "../lib/rate-limit";
import { verifyTurnstile } from "../lib/turnstile";
import { jsonBody, queryParams, zAddress } from "../lib/validate";

export const communities = new Hono<AppBindings>();
type C = Context<AppBindings>;

const flag: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (c.env.FEATURE_COMMUNITIES !== "on") throw new ApiException("not_found", "Route not found");
  await next();
};
communities.use("/communities", flag);
communities.use("/communities/*", flag);
communities.use("/discover/communities", flag);

const me = (c: C) => c.get("wallet") as string;
const ip = (c: C) => c.req.header("cf-connecting-ip") ?? "local";

async function load(c: C): Promise<CommunityRow> {
  const row = await communityBySlug(c.env, c.req.param("slug") ?? "");
  if (!row) notAvailable();
  return row;
}

/** Role used for running the community: membership, and site admins as admins of starters. */
async function roleIn(c: C, row: CommunityRow, wallet: string | null) {
  if (!wallet) return { role: null as CommunityRole | null, member: null as MemberRow | null };
  const member = await membershipOf(c.env, row.id, wallet);
  let role = member?.status === "active" ? member.role : null;
  // Site admins run the starters even after joining one as a plain member.
  if ((!role || role === "member") && row.kind === "starter" && isAdminWallet(c.env, wallet)) {
    role = "admin";
  }
  return { role, member };
}

async function requireAction(c: C, row: CommunityRow, action: CommunityAction) {
  // A moderation takedown freezes the community for its team too (restore is moderation's).
  if (row.removed_at !== null && action !== "archive") notAvailable();
  const { role } = await roleIn(c, row, me(c));
  if (!canDo(role, action))
    throw new ApiException("forbidden", "Only the community's team can do that.");
  return role;
}

/** Active member of a live community, or the same 404 an outsider gets (banned, private, removed). */
async function requireLiveMember(c: C, row: CommunityRow) {
  const access = await communityAccess(c.env, row.id, me(c), { fresh: true });
  if (!access.exists || access.archived || access.role === null) notAvailable();
}

async function canSee(c: C, row: CommunityRow, wallet: string | null) {
  const access = await communityAccess(c.env, row.id, wallet);
  return canReadAccess(access) || isAdminWallet(c.env, wallet ?? undefined);
}

const doc = (
  method: "get" | "post" | "put" | "patch" | "delete",
  path: string,
  summary: string,
  extra: { body?: z.ZodType; query?: z.ZodObject; auth?: boolean } = {},
) => describeRoute({ method, path: `/api/v1${path}`, summary, tags: ["communities"], ...extra });

// ---------- discovery ----------

doc(
  "get",
  "/discover/communities",
  "Discover communities: trending, popular, recommended, interests, followed, search, creators",
  {
    query: zDiscoverQuery,
  },
);
communities.get("/discover/communities", queryParams(zDiscoverQuery), async (c) => {
  const q = c.req.valid("query");
  const viewer = await viewerOf(c);
  await rateLimit(c.env, `communities:discover:${viewer ?? ip(c)}`, 60, 60);
  const result = await discover(c.env, q.mode, viewer, { q: q.q, tag: q.tag });
  c.header("cache-control", viewer ? "private, max-age=30" : "public, max-age=60");
  return c.json(result);
});

// ---------- the viewer's own lists (static paths before /:slug) ----------

doc("get", "/communities/mine", "Communities you are in, asked to join or invited to", {
  auth: true,
});
communities.get("/communities/mine", requireSession, async (c) =>
  c.json({ communities: await myCommunities(c.env, me(c)) }),
);

doc("get", "/communities/interests", "Your interest tags (up to 5)", { auth: true });
communities.get("/communities/interests", requireSession, async (c) =>
  c.json({ tags: await interestTags(c.env, me(c)) }),
);

doc("put", "/communities/interests", "Set your interest tags", { body: zInterests, auth: true });
communities.put("/communities/interests", requireSession, jsonBody(zInterests), async (c) => {
  await setInterestTags(c.env, me(c), c.req.valid("json").tags);
  return c.json({ tags: c.req.valid("json").tags });
});

// ---------- create ----------

doc(
  "post",
  "/communities",
  "Start a community (24 h signed in, one ticket played, 3 owned, 1 a day)",
  {
    body: zCreateCommunity,
    auth: true,
  },
);
communities.post("/communities", requireSession, jsonBody(zCreateCommunity), async (c) => {
  const body = c.req.valid("json");
  const wallet = me(c);
  const now = nowSecs();
  const { first } = await checkCreateLimits(c.env, wallet, now);
  if (first) {
    await verifyTurnstile(c.env, {
      token: body.turnstileToken,
      ip: ip(c),
      hostname: new URL(c.req.url).hostname,
      action: "community_create",
    });
  }
  assertAllowed(await canPostIn(c.env, wallet, { kind: "public" }, "post"));
  const row = await createCommunity(c.env, wallet, body, now);
  return c.json({ community: toSummary(row) }, 201);
});

// ---------- the page ----------

doc("get", "/communities/{slug}", "A community page: card, rules, your membership, stats");
communities.get("/communities/:slug", async (c) => {
  const row = await load(c);
  const viewer = await viewerOf(c);
  const { role, member } = await roleIn(c, row, viewer);
  const staff =
    role === "owner" ||
    role === "admin" ||
    role === "mod" ||
    isAdminWallet(c.env, viewer ?? undefined);
  if (row.archived_at !== null && !staff) notAvailable();
  const full =
    row.visibility === "public" || role !== null || isAdminWallet(c.env, viewer ?? undefined);
  const [statsRow, transfer] = await Promise.all([
    full
      ? c.env.DB.prepare("SELECT * FROM community_stats WHERE community_id = ?1")
          .bind(row.id)
          .first<Record<string, number | string | null>>()
      : null,
    role === "owner" || (viewer && member?.status === "active")
      ? pendingTransfer(c.env, row.id, nowSecs())
      : null,
  ]);
  const top = statsRow
    ? parseJsonArray<{ wallet: string; score: number }>(statsRow.top_contributors as string)
    : [];
  const showTransfer = transfer && (role === "owner" || transfer.to_wallet === viewer);
  const showOwner = row.owner !== SYSTEM_OWNER && full;
  const cards = await getProfileCards(
    c.env,
    [
      ...top.map((t) => t.wallet),
      ...(showOwner ? [row.owner] : []),
      ...(showTransfer ? [transfer.to_wallet] : []),
    ],
    viewer ?? undefined,
  );
  const stats: CommunityStats | null =
    Number(statsRow?.computed_at ?? 0) > 0 && statsRow
      ? {
          members: row.member_count,
          joined7d: Number(statsRow.joined_7d ?? 0),
          active7d: Number(statsRow.active_7d ?? 0),
          posts7d: Number(statsRow.posts_7d ?? 0),
          eventsUpcoming: Number(statsRow.events_upcoming ?? 0),
          attended7d: Number(statsRow.attended_7d ?? 0),
          topContributors: top.map((t) => ({
            card: cards.get(t.wallet) as ProfileCard,
            score: t.score,
          })),
          boardRebuiltAt: (statsRow.board_rebuilt_at as number | null) ?? null,
          computedAt: Number(statsRow.computed_at ?? 0),
        }
      : null;
  // Outsiders of a private community get its card only: no rules, member count or chat room.
  // (Joining with a code returns the rules in the 409 so they can be accepted.)
  const page: CommunityPage & { restricted: boolean } = {
    ...toSummary(row),
    ...(full ? {} : { memberCount: 0 }),
    rules: full ? parseJsonArray(row.rules) : [],
    rulesVersion: full ? row.rules_version : 0,
    owner: showOwner ? (cards.get(row.owner) ?? null) : null,
    archived: row.archived_at !== null,
    me: member
      ? {
          status: member.status,
          role: member.status === "active" ? member.role : null,
          notifyPref: member.notify_pref,
          rulesAccepted: member.rules_accepted,
        }
      : null,
    can: actionsFor(role),
    stats,
    chatRoomId: full ? roomIdFor("community", row.id) : "",
    assetRoomId:
      row.id === "sol"
        ? roomIdFor("asset", "SOL")
        : row.id === "btc"
          ? roomIdFor("asset", "BTC")
          : null,
    pendingTransfer: showTransfer
      ? { to: cards.get(transfer.to_wallet) as ProfileCard, expiresAt: transfer.expires_at }
      : null,
    restricted: !full,
  };
  c.header("cache-control", "private, max-age=0");
  return c.json({ community: page });
});

doc("patch", "/communities/{slug}", "Edit settings (owner, admins)", {
  body: zUpdateCommunity,
  auth: true,
});
communities.patch("/communities/:slug", requireSession, jsonBody(zUpdateCommunity), async (c) => {
  const row = await load(c);
  await requireAction(c, row, "edit_settings");
  await updateCommunity(c.env, me(c), row, c.req.valid("json"), nowSecs());
  return c.json({ community: toSummary((await communityBySlug(c.env, row.slug)) as CommunityRow) });
});

doc("put", "/communities/{slug}/rules", "Replace the rules (members accept the new version)", {
  body: zRulesBody,
  auth: true,
});
communities.put("/communities/:slug/rules", requireSession, jsonBody(zRulesBody), async (c) => {
  const row = await load(c);
  await requireAction(c, row, "edit_rules");
  const version = await setRules(c.env, me(c), row, c.req.valid("json").rules, nowSecs());
  return c.json({ rules: c.req.valid("json").rules, rulesVersion: version });
});

doc("post", "/communities/{slug}/rules/accept", "Accept the current rules", {
  body: zAcceptRules,
  auth: true,
});
communities.post(
  "/communities/:slug/rules/accept",
  requireSession,
  jsonBody(zAcceptRules),
  async (c) => {
    const row = await load(c);
    const { version } = c.req.valid("json");
    if (version !== row.rules_version) {
      throw new ApiException("conflict", "The rules changed. Read them again.", {
        version: row.rules_version,
      });
    }
    await c.env.DB.prepare(
      `UPDATE community_members SET rules_accepted = ?3, updated_at = ?4
     WHERE community_id = ?1 AND wallet = ?2 AND status = 'active'`,
    )
      .bind(row.id, me(c), version, nowSecs())
      .run();
    return c.json({ ok: true, rulesAccepted: version });
  },
);

doc("post", "/communities/{slug}/archive", "Archive the community (owner)", { auth: true });
communities.post("/communities/:slug/archive", requireSession, async (c) => {
  const row = await load(c);
  await requireAction(c, row, "archive");
  await setArchived(c.env, row, true);
  return c.json({ ok: true });
});
communities.delete("/communities/:slug/archive", requireSession, async (c) => {
  const row = await load(c);
  await requireAction(c, row, "archive");
  await setArchived(c.env, row, false);
  return c.json({ ok: true });
});

// ---------- membership ----------

doc("post", "/communities/{slug}/join", "Join, ask to join, or accept an invite (idempotent)", {
  body: zJoinBody,
  auth: true,
});
communities.post("/communities/:slug/join", requireSession, jsonBody(zJoinBody), async (c) => {
  const row = await load(c);
  await rateLimit(c.env, `communities:join:${me(c)}`, 30, 3600);
  const body = c.req.valid("json");
  const r = await join(c.env, c.executionCtx, row, me(c), body, nowSecs());
  return c.json(r);
});

doc("post", "/communities/{slug}/leave", "Leave, or withdraw a request (idempotent)", {
  auth: true,
});
communities.post("/communities/:slug/leave", requireSession, async (c) => {
  const row = await load(c);
  await rateLimit(c.env, `communities:leave:${me(c)}`, 30, 3600);
  await leave(c.env, row, me(c), nowSecs());
  return c.json({ ok: true });
});

doc("patch", "/communities/{slug}/me", "Your notification choice for this community", {
  body: zMyMembership,
  auth: true,
});
communities.patch("/communities/:slug/me", requireSession, jsonBody(zMyMembership), async (c) => {
  const row = await load(c);
  const r = await c.env.DB.prepare(
    `UPDATE community_members SET notify_pref = ?3, updated_at = ?4
     WHERE community_id = ?1 AND wallet = ?2 AND status = 'active'`,
  )
    .bind(row.id, me(c), c.req.valid("json").notifyPref, nowSecs())
    .run();
  if (!r.meta.changes) throw new ApiException("not_found", "Join first");
  return c.json({ notifyPref: c.req.valid("json").notifyPref });
});

const zMembersQuery = z.object({
  role: z.enum(["owner", "admin", "mod", "member"]).optional(),
  /** "banned" is for the team only. */
  status: z.enum(["active", "banned"]).default("active"),
  /** Handle prefix (wallet search would let anyone probe hidden wallets). */
  q: z.string().trim().max(20).optional(),
  cursor: z
    .string()
    .regex(/^\d+:\d+$/)
    .optional(),
});
const MEMBERS_PAGE = 30;
const SEARCH_CAP = 20;

/**
 * List rows with cards. The team gets a `ref` on every row to act on (accept, ban, role); the
 * wallet itself only appears when the card shows it, so a hidden wallet never leaves the Worker.
 */
async function memberRows<T extends { wallet: string }>(
  c: C,
  communityId: string,
  rows: T[],
  viewer: string | null,
  staff: boolean,
) {
  const cards = await getProfileCards(
    c.env,
    rows.map((r) => r.wallet),
    viewer ?? undefined,
  );
  return Promise.all(
    rows.map(async ({ wallet, ...rest }) => {
      const card = cards.get(wallet) as ProfileCard;
      return {
        ...rest,
        card,
        ...(staff ? { ref: await memberRef(c.env, communityId, wallet) } : {}),
      };
    }),
  );
}

async function memberParam(c: C, row: CommunityRow, value: string): Promise<string> {
  const wallet = await resolveMember(c.env, row.id, value);
  if (!wallet) throw new ApiException("not_found", "Not a member");
  return wallet;
}

doc("get", "/communities/{slug}/members", "Members, with a role filter and handle search", {
  query: zMembersQuery,
});
communities.get("/communities/:slug/members", queryParams(zMembersQuery), async (c) => {
  const row = await load(c);
  const viewer = await viewerOf(c);
  if (!(await canSee(c, row, viewer))) notAvailable();
  await rateLimit(c.env, `communities:members:${viewer ?? ip(c)}`, 60, 60);
  const q = c.req.valid("query");
  // Handle search is the costly path: a tighter limit per wallet (or address) on top.
  if (q.q) await rateLimit(c.env, `communities:member-search:${viewer ?? ip(c)}`, 20, 60);
  const { role: viewerRole } = await roleIn(c, row, viewer);
  const staff =
    viewerRole === "owner" ||
    viewerRole === "admin" ||
    viewerRole === "mod" ||
    isAdminWallet(c.env, viewer ?? undefined);
  if (q.status === "banned" && !staff) {
    throw new ApiException("forbidden", "Only the community's team can do that.");
  }
  const [afterKey, afterRow] = q.cursor ? q.cursor.split(":").map(Number) : [-1, 0];
  const search = q.q?.replace(/^@/, "").toLowerCase();
  const orderCol = q.status === "banned" ? "m.updated_at" : "m.joined_at";
  const binds: unknown[] = [row.id, afterKey, afterRow, viewer ?? "", staff ? 1 : 0, q.status];
  let where = "";
  if (q.role) {
    binds.push(q.role);
    where += ` AND m.role = ?${binds.length}`;
  }
  if (search) {
    // An indexed range on profiles.handle_key (the folded handle), not a LIKE scan. Folding is
    // per character, so a prefix of the key is the key of a prefix.
    const key = handleKey(search);
    if (key.length < 2) return c.json({ members: [], nextCursor: null });
    binds.push(key, `${key}\uffff`);
    where += ` AND m.wallet IN (SELECT wallet FROM profiles
                                WHERE handle_key >= ?${binds.length - 1} AND handle_key < ?${binds.length})`;
  }
  // Members who turned off "appear in suggestions" are left out for everyone but the team.
  const { results } = await c.env.DB.prepare(
    `SELECT m.rowid AS rid, m.wallet, m.role, m.joined_at, ${orderCol} AS k
       FROM community_members m
       LEFT JOIN privacy_settings ps ON ps.wallet = m.wallet
     WHERE m.community_id = ?1 AND m.status = ?6
       AND (${orderCol} > ?2 OR (${orderCol} = ?2 AND m.rowid > ?3))
       AND (?5 = 1 OR m.wallet = ?4 OR COALESCE(ps.appear_in_suggestions, 1) = 1)
       ${where}
     ORDER BY ${orderCol}, m.rowid LIMIT ${(search ? SEARCH_CAP : MEMBERS_PAGE) + 1}`,
  )
    .bind(...binds)
    .all<{ rid: number; wallet: string; role: CommunityRole; joined_at: number; k: number }>();
  const cap = search ? SEARCH_CAP : MEMBERS_PAGE;
  const blocked = viewer ? await blockedSet(c.env, viewer) : new Set<string>();
  const kept = results.slice(0, cap);
  const last = kept.at(-1);
  const page = kept.filter((r) => !blocked.has(r.wallet));
  const members = await memberRows(
    c,
    row.id,
    page.map((r) => ({ wallet: r.wallet, role: r.role, joinedAt: r.joined_at })),
    viewer,
    staff,
  );
  return c.json({
    members,
    nextCursor: !search && results.length > cap && last ? `${last.k}:${last.rid}` : null,
  });
});

doc("get", "/communities/{slug}/requests", "Join requests waiting (team)", { auth: true });
communities.get("/communities/:slug/requests", requireSession, async (c) => {
  const row = await load(c);
  await requireAction(c, row, "manage_requests");
  const { results } = await c.env.DB.prepare(
    `SELECT wallet, updated_at AS at FROM community_members
     WHERE community_id = ?1 AND status = 'pending' ORDER BY updated_at LIMIT 200`,
  )
    .bind(row.id)
    .all<{ wallet: string; at: number }>();
  return c.json({ requests: await memberRows(c, row.id, results, me(c), true) });
});

doc("post", "/communities/{slug}/requests", "Accept or reject join requests in bulk (team)", {
  body: zRequestsBody,
  auth: true,
});
communities.post(
  "/communities/:slug/requests",
  requireSession,
  jsonBody(zRequestsBody),
  async (c) => {
    const row = await load(c);
    await requireAction(c, row, "manage_requests");
    const { wallets, action } = c.req.valid("json");
    const resolved = await resolveMembers(c.env, row.id, wallets);
    const targets = resolved.filter((w): w is string => w !== null);
    const changed = await decideRequests(c.env, row, targets, action, nowSecs());
    // A count only: a hidden wallet never comes back.
    return c.json({ changed });
  },
);

doc("post", "/communities/{slug}/roles", "Make someone an admin, a mod, or a member again", {
  body: zRoleBody,
  auth: true,
});
communities.post("/communities/:slug/roles", requireSession, jsonBody(zRoleBody), async (c) => {
  const row = await load(c);
  const role = await requireAction(c, row, "set_mod");
  const body = c.req.valid("json");
  await setRole(c.env, row, role, await memberParam(c, row, body.wallet), body.role, nowSecs());
  return c.json({ ok: true });
});

doc("post", "/communities/{slug}/bans", "Ban someone from this community (team with ban rights)", {
  body: zWalletBody,
  auth: true,
});
communities.post("/communities/:slug/bans", requireSession, jsonBody(zWalletBody), async (c) => {
  const row = await load(c);
  const wallet = me(c);
  const allowed =
    isAdminWallet(c.env, wallet) ||
    (await communityPolicy.canModerate(c.env, wallet, row.id, "ban"));
  if (!allowed) throw new ApiException("forbidden", "Only the community's team can do that.");
  const { role } = await roleIn(c, row, wallet);
  const target = await memberParam(c, row, c.req.valid("json").wallet);
  await ban(c.env, row, wallet, role, target, nowSecs());
  return c.json({ ok: true });
});

communities.delete("/communities/:slug/bans/:wallet", requireSession, async (c) => {
  const row = await load(c);
  const wallet = me(c);
  const allowed =
    isAdminWallet(c.env, wallet) ||
    (await communityPolicy.canModerate(c.env, wallet, row.id, "ban"));
  if (!allowed) throw new ApiException("forbidden", "Only the community's team can do that.");
  await unban(c.env, row, await memberParam(c, row, c.req.param("wallet")), nowSecs());
  return c.json({ ok: true });
});

// ---------- ownership ----------

doc("post", "/communities/{slug}/transfer", "Offer the community to a member (they must accept)", {
  body: zWalletBody,
  auth: true,
});
communities.post(
  "/communities/:slug/transfer",
  requireSession,
  jsonBody(zWalletBody),
  async (c) => {
    const row = await load(c);
    if (row.owner !== me(c))
      throw new ApiException("forbidden", "Only the owner can hand it over.");
    const target = await memberParam(c, row, c.req.valid("json").wallet);
    await offerTransfer(c.env, row, target, nowSecs());
    return c.json({ ok: true });
  },
);

communities.post("/communities/:slug/transfer/accept", requireSession, async (c) => {
  const row = await load(c);
  await acceptTransfer(c.env, row, me(c), nowSecs());
  return c.json({ ok: true });
});

communities.delete("/communities/:slug/transfer", requireSession, async (c) => {
  const row = await load(c);
  const offer = await pendingTransfer(c.env, row.id, nowSecs());
  if (row.owner !== me(c) && offer?.to_wallet !== me(c)) notAvailable();
  await cancelTransfer(c.env, row.id);
  return c.json({ ok: true });
});

// ---------- invites ----------

doc("post", "/communities/{slug}/invites", "Make an invite link (20 a day per admin)", {
  body: zCreateInvite,
  auth: true,
});
communities.post(
  "/communities/:slug/invites",
  requireSession,
  jsonBody(zCreateInvite),
  async (c) => {
    const row = await load(c);
    if (row.archived_at !== null) notAvailable();
    await requireAction(c, row, "invite");
    await rateLimit(
      c.env,
      `communities:invites:${me(c)}`,
      COMMUNITY_LIMITS.invitesPerAdminPerDay,
      86_400,
      "That's enough invites for today",
    );
    const body = c.req.valid("json");
    const inv = await createInvite(c.env, row, me(c), body.maxUses, body.expiresHours, nowSecs());
    return c.json(
      {
        invite: {
          code: inv.code,
          maxUses: inv.max_uses,
          uses: 0,
          expiresAt: inv.expires_at,
          url: `/c/${row.slug}?invite=${inv.code}`,
        },
      },
      201,
    );
  },
);

communities.get("/communities/:slug/invites", requireSession, async (c) => {
  const row = await load(c);
  await requireAction(c, row, "invite");
  const { results } = await c.env.DB.prepare(
    `SELECT code, created_by, max_uses, uses, expires_at, revoked_at, created_at
     FROM community_invites WHERE community_id = ?1 ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(row.id)
    .all<{
      code: string;
      created_by: string;
      max_uses: number;
      uses: number;
      expires_at: number;
      revoked_at: number | null;
      created_at: number;
    }>();
  const cards = await getProfileCards(
    c.env,
    results.map((r) => r.created_by),
    me(c),
  );
  return c.json({
    invites: results.map((r) => ({
      code: r.code,
      createdBy: cards.get(r.created_by) as ProfileCard,
      maxUses: r.max_uses,
      uses: r.uses,
      expiresAt: r.expires_at,
      revoked: r.revoked_at !== null,
      url: `/c/${row.slug}?invite=${r.code}`,
    })),
  });
});

communities.delete("/communities/:slug/invites/:code", requireSession, async (c) => {
  const row = await load(c);
  await requireAction(c, row, "invite");
  await c.env.DB.prepare(
    "UPDATE community_invites SET revoked_at = ?3 WHERE code = ?1 AND community_id = ?2 AND revoked_at IS NULL",
  )
    .bind(c.req.param("code"), row.id, nowSecs())
    .run();
  return c.json({ ok: true });
});

doc("post", "/communities/{slug}/invites/direct", "Invite one player by handle or wallet", {
  body: zDirectInvite,
  auth: true,
});
communities.post(
  "/communities/:slug/invites/direct",
  requireSession,
  jsonBody(zDirectInvite),
  async (c) => {
    const row = await load(c);
    if (row.archived_at !== null) notAvailable();
    await requireAction(c, row, "invite");
    const body = c.req.valid("json");
    // Count the try before looking anyone up, so probing wallets burns the daily allowance.
    await rateLimit(
      c.env,
      `communities:invites:${me(c)}`,
      COMMUNITY_LIMITS.invitesPerAdminPerDay,
      86_400,
      "That's enough invites for today",
    );
    const target = body.wallet
      ? await resolveMember(c.env, row.id, body.wallet)
      : await walletForHandle(c.env, body.handle as string);
    // A raw wallet that is hidden or private answers exactly like one nobody knows: the same
    // 200, nothing written, nobody told.
    if (!target && body.wallet && zAddress.safeParse(body.wallet).success) {
      return c.json({ status: "invited" });
    }
    if (!target || !zAddress.safeParse(target).success) notAvailable();
    if (target === me(c)) throw new ApiException("bad_request", "You're already here.");
    const status = await inviteWallet(c.env, c.executionCtx, row, me(c), target, nowSecs());
    return c.json({ status });
  },
);

// ---------- events ----------

doc("get", "/communities/{slug}/events", "Upcoming, live and recent events");
communities.get("/communities/:slug/events", async (c) => {
  const row = await load(c);
  const viewer = await viewerOf(c);
  if (!(await canSee(c, row, viewer))) notAvailable();
  return c.json({ events: await listEvents(c.env, row.id, viewer, nowSecs()) });
});

doc("post", "/communities/{slug}/events", "Create an event (team)", {
  body: zCreateEvent,
  auth: true,
});
communities.post("/communities/:slug/events", requireSession, jsonBody(zCreateEvent), async (c) => {
  const row = await load(c);
  if (row.archived_at !== null) notAvailable();
  await requireAction(c, row, "create_event");
  await rateLimit(
    c.env,
    `communities:events:${row.id}`,
    10,
    86_400,
    "That's enough events for today",
  );
  const body = c.req.valid("json");
  // The host is a wallet or a ref (the team only ever sees refs for hidden wallets) and has to be
  // an active member, so an event can't carry someone else's name.
  let host = me(c);
  if (body.host) {
    const wanted = await resolveMember(c.env, row.id, body.host);
    const m = wanted ? await membershipOf(c.env, row.id, wanted) : null;
    if (!wanted || m?.status !== "active") {
      throw new ApiException("bad_request", "The host has to be a member of this community.");
    }
    host = wanted;
  }
  const text = await checkContent(c.env, {
    wallet: me(c),
    scope: { kind: "community", id: row.id },
    kind: "post",
    text: `${body.title}\n${body.description}`,
    links: body.sponsorUrl ? [body.sponsorUrl] : undefined,
  });
  if (text.verdict !== "allow") {
    throw new ApiException(
      "bad_request",
      "Some of that text isn't allowed here. Try rewording it.",
    );
  }
  return c.json({ event: await createEvent(c.env, row, me(c), { ...body, host }, nowSecs()) }, 201);
});

communities.delete("/communities/:slug/events/:id{[0-9]+}", requireSession, async (c) => {
  const row = await load(c);
  await requireAction(c, row, "create_event");
  await cancelEvent(c.env, row.id, Number(c.req.param("id")), nowSecs());
  return c.json({ ok: true });
});

doc("put", "/communities/{slug}/events/{id}/rsvp", "RSVP to an event (members)", { auth: true });
communities.put("/communities/:slug/events/:id{[0-9]+}/rsvp", requireSession, async (c) => {
  const row = await load(c);
  await requireLiveMember(c, row);
  await rateLimit(c.env, `communities:rsvp:${me(c)}`, 60, 3600);
  return c.json({
    event: await setRsvp(c.env, row.id, Number(c.req.param("id")), me(c), true, nowSecs()),
  });
});
communities.delete("/communities/:slug/events/:id{[0-9]+}/rsvp", requireSession, async (c) => {
  const row = await load(c);
  await requireLiveMember(c, row);
  await rateLimit(c.env, `communities:rsvp:${me(c)}`, 60, 3600);
  return c.json({
    event: await setRsvp(c.env, row.id, Number(c.req.param("id")), me(c), false, nowSecs()),
  });
});

// ---------- announcements ----------

doc("get", "/communities/{slug}/announcements", "The latest announcements");
communities.get("/communities/:slug/announcements", async (c) => {
  const row = await load(c);
  const viewer = await viewerOf(c);
  if (!(await canSee(c, row, viewer))) notAvailable();
  const list = await listAnnouncements(c.env, row.id);
  const cards = await getProfileCards(
    c.env,
    list.map((a) => a.author),
    viewer ?? undefined,
  );
  return c.json({
    announcements: list.map((a) => ({ ...a, author: cards.get(a.author) as ProfileCard })),
  });
});

doc(
  "post",
  "/communities/{slug}/announcements",
  "Post an announcement: pinned in chat, sent to members who opted in",
  {
    body: zAnnounce,
    auth: true,
  },
);
communities.post(
  "/communities/:slug/announcements",
  requireSession,
  jsonBody(zAnnounce),
  async (c) => {
    const row = await load(c);
    if (row.archived_at !== null) notAvailable();
    await requireAction(c, row, "announce");
    const scope = { kind: "community" as const, id: row.id };
    if (!isAdminWallet(c.env, me(c))) assertAllowed(await canPostIn(c.env, me(c), scope, "post"));
    const { text } = c.req.valid("json");
    const check = await checkContent(c.env, { wallet: me(c), scope, kind: "post", text });
    if (check.verdict !== "allow") {
      throw new ApiException(
        "bad_request",
        "Some of that text isn't allowed here. Try rewording it.",
      );
    }
    await rateLimit(
      c.env,
      `communities:announce:${row.id}`,
      5,
      86_400,
      "That's enough announcements for today",
    );
    const id = await announce(c.env, row, me(c), text, nowSecs());
    return c.json({ id }, 201);
  },
);

// ---------- mod log ----------

doc("get", "/communities/{slug}/modlog", "Moderation actions in this community (team)", {
  auth: true,
});
communities.get("/communities/:slug/modlog", requireSession, async (c) => {
  const row = await load(c);
  await requireAction(c, row, "view_mod_log");
  if (!(await tableExists(c.env.DB, "mod_log"))) return c.json({ entries: [] });
  const { results } = await c.env.DB.prepare(
    `SELECT id, actor, action, target_kind, target_id, target_wallet, reason, created_at
     FROM mod_log WHERE scope = ?1 ORDER BY id DESC LIMIT 50`,
  )
    .bind(communityScopeKey(row.id))
    .all<{
      id: number;
      actor: string;
      action: string;
      target_kind: string;
      target_id: string;
      target_wallet: string | null;
      reason: string;
      created_at: number;
    }>();
  const cards = await getProfileCards(
    c.env,
    results.flatMap((r) => (r.target_wallet ? [r.actor, r.target_wallet] : [r.actor])),
    me(c),
  );
  return c.json({
    entries: await Promise.all(
      results.map(async (r) => ({
        id: r.id,
        actor: cards.get(r.actor) as ProfileCard,
        action: r.action,
        targetKind: r.target_kind,
        // A raw wallet as target id would undo a hidden wallet: hand out a ref instead.
        targetId: isAddress(r.target_id)
          ? await memberRef(c.env, row.id, r.target_id)
          : r.target_id,
        target: r.target_wallet ? (cards.get(r.target_wallet) as ProfileCard) : null,
        reason: r.reason,
        createdAt: r.created_at,
      })),
    ),
  });
});
