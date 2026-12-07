// Owned by workstream: social-graph. Follows, lists, feed, discovery, privacy and mutes.
// Every route answers 404 unless FEATURE_SOCIAL_GRAPH is "on" (the graph.ts helpers work either way).
//   GET    /follows/:target                 viewer's follow state with target (wallet or handle)
//   POST   /follows/:target                 follow (pending for a private account)
//   DELETE /follows/:target                 unfollow or withdraw a request
//   PUT    /follows/:target/bell  {on}      alerts for a followed player
//   GET    /follows/requests                pending requests to me
//   POST   /follows/requests/:wallet/accept|decline
//   GET    /players/:handle/social          counts + viewer state (profile chip)
//   GET    /players/:handle/followers|following   30 a page, cursor
//   GET    /feed                            followed players' activity, 72 h
//   GET    /feed/communities                posts from communities followed players are in
//   GET    /discover/players                popular players (nightly)
//   GET    /discover/suggested              friends of friends, then popular
//   GET|PUT /me/privacy
//   GET    /mutes, POST /mutes/:target {scope}, DELETE /mutes/:target
import { LIST_PAGE, MUTE_SCOPES, type Privacy, privacyUpdateSchema } from "@safecrack/shared";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { requireSession, SESSION_COOKIE } from "../auth/session";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit, rateLimit } from "../lib/rate-limit";
import { jsonBody } from "../lib/validate";
import { communityFeed, profiles, safety } from "../social/deps";
import { discoveryList, forgetSuggestions, suggestionsFor } from "../social/discovery";
import { decodeCursor, feedActors, readActivities, toItems } from "../social/feed";
import {
  acceptRequest,
  declineRequest,
  edgeOf,
  follow,
  NOT_AVAILABLE,
  setBell,
  unfollow,
} from "../social/follows";
import { forgetWallet, getPrivacy, isFollowing } from "../social/graph";
import "../social/hooks";

export const social = new Hono<AppBindings>();
type C = Context<AppBindings>;

const flagOn: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (c.env.FEATURE_SOCIAL_GRAPH !== "on") throw new ApiException("not_found", "Route not found");
  await next();
};

/** The signed-in wallet, or undefined (public reads still work signed out). */
async function viewerOf(c: C): Promise<string | undefined> {
  if (!getCookie(c, SESSION_COOKIE)) return undefined;
  try {
    await requireSession(c, async () => {});
    return c.get("wallet");
  } catch {
    return undefined;
  }
}

const me = (c: C) => c.get("wallet") as string;

/** A handle or a public wallet to a wallet; a block either way reads as missing. */
async function targetOf(c: C, raw: string, viewer?: string): Promise<string> {
  const wallet = await profiles.resolve(c.env, raw);
  if (!wallet) throw new ApiException("not_found", NOT_AVAILABLE);
  if (viewer && viewer !== wallet && (await safety.blockedSet(c.env, viewer)).has(wallet)) {
    throw new ApiException("not_found", NOT_AVAILABLE);
  }
  return wallet;
}

/** A private profile's counts and lists are the owner's alone; everyone else gets the same refusal. */
async function assertProfileOpen(c: C, target: string, viewer: string | undefined): Promise<void> {
  if (viewer === target) return;
  const card = (await profiles.getProfileCards(c.env, [target], viewer, true)).get(target);
  if (card?.private) throw new ApiException("not_found", NOT_AVAILABLE);
}

const waitUntil = (c: C) => (p: Promise<unknown>) => c.executionCtx.waitUntil(p);

// ---------------------------------------------------------------------------------------------
// Follows

const FollowResponse = z.object({
  state: z.enum(["none", "requested", "following"]),
  bell: z.boolean(),
  followsYou: z.boolean().optional(),
});

describeRoute({
  method: "get",
  path: "/api/v1/follows/{target}",
  summary: "Your follow state with a player",
  tags: ["social"],
  auth: true,
  response: FollowResponse,
});
social.get("/follows/requests", flagOn, requireSession, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, follower, created_at FROM follows WHERE followee = ? AND status = 'pending'
     ORDER BY created_at DESC, id DESC LIMIT 100`,
  )
    .bind(me(c))
    .all<{ id: number; follower: string; created_at: number }>();
  const cards = await profiles.getProfileCards(
    c.env,
    results.map((r) => r.follower),
    me(c),
  );
  // The request id is what accept/decline take, so a hidden wallet never leaves the server.
  return c.json({
    items: results.map((r) => ({
      id: r.id,
      player: cards.get(r.follower),
      requestedAt: r.created_at,
    })),
  });
});

social.get("/follows/:target", flagOn, requireSession, async (c) => {
  const target = await targetOf(c, c.req.param("target"), me(c));
  const [out, back] = await Promise.all([
    edgeOf(c.env, me(c), target),
    isFollowing(c.env, target, me(c)),
  ]);
  return c.json({
    state: out ? (out.status === "active" ? "following" : "requested") : "none",
    bell: out?.notify_bell === 1,
    followsYou: back,
  });
});

describeRoute({
  method: "post",
  path: "/api/v1/follows/{target}",
  summary: "Follow a player (a request if their account is private)",
  tags: ["social"],
  auth: true,
  response: FollowResponse,
});
social.post("/follows/:target", flagOn, requireSession, async (c) => {
  const target = await targetOf(c, c.req.param("target"), me(c));
  const res = await follow(c.env, me(c), target, waitUntil(c));
  forgetSuggestions(me(c));
  return c.json(res);
});

describeRoute({
  method: "delete",
  path: "/api/v1/follows/{target}",
  summary: "Unfollow, or withdraw a follow request",
  tags: ["social"],
  auth: true,
  response: FollowResponse,
});
social.delete("/follows/:target", flagOn, requireSession, async (c) => {
  const wallet = await profiles.resolve(c.env, c.req.param("target"));
  if (!wallet) throw new ApiException("not_found", NOT_AVAILABLE);
  const res = await unfollow(c.env, me(c), wallet);
  return c.json(res);
});

const BellBody = z.object({ on: z.boolean() });
describeRoute({
  method: "put",
  path: "/api/v1/follows/{target}/bell",
  summary: "Turn alerts for a followed player on or off",
  tags: ["social"],
  auth: true,
  body: BellBody,
  response: FollowResponse,
});
social.put("/follows/:target/bell", flagOn, requireSession, jsonBody(BellBody), async (c) => {
  const target = await targetOf(c, c.req.param("target"), me(c));
  return c.json(await setBell(c.env, me(c), target, c.req.valid("json").on));
});

for (const action of ["accept", "decline"] as const) {
  describeRoute({
    method: "post",
    path: `/api/v1/follows/requests/{id}/${action}`,
    summary: action === "accept" ? "Accept a follow request" : "Decline a follow request (silent)",
    tags: ["social"],
    auth: true,
  });
  social.post(`/follows/requests/:id/${action}`, flagOn, requireSession, async (c) => {
    const row = await c.env.DB.prepare("SELECT follower FROM follows WHERE id = ? AND followee = ?")
      .bind(Number(c.req.param("id")) || 0, me(c))
      .first<{ follower: string }>();
    if (!row) return c.json({ ok: false });
    const requester = row.follower;
    const done =
      action === "accept"
        ? await acceptRequest(c.env, me(c), requester)
        : await declineRequest(c.env, me(c), requester);
    return c.json({ ok: done });
  });
}

// ---------------------------------------------------------------------------------------------
// Counts and lists

async function countsOf(c: C, wallet: string) {
  const row = await c.env.DB.prepare(
    "SELECT followers, following, requests FROM follow_counts WHERE wallet = ?",
  )
    .bind(wallet)
    .first<{ followers: number; following: number; requests: number }>();
  return {
    followers: row?.followers ?? 0,
    following: row?.following ?? 0,
    requests: row?.requests ?? 0,
  };
}

describeRoute({
  method: "get",
  path: "/api/v1/players/{handle}/social",
  summary: "Follower and following counts, and your follow state",
  tags: ["social"],
});
social.get("/players/:handle/social", flagOn, async (c) => {
  localLimit(`social-read:${c.req.header("cf-connecting-ip") ?? "local"}`, 120, 60);
  const viewer = await viewerOf(c);
  const target = await targetOf(c, c.req.param("handle"), viewer);
  await assertProfileOpen(c, target, viewer);
  const counts = await countsOf(c, target);
  const out = viewer && viewer !== target ? await edgeOf(c.env, viewer, target) : null;
  return c.json({
    followers: counts.followers,
    following: counts.following,
    // Only the owner sees how many requests wait.
    requests: viewer === target ? counts.requests : undefined,
    state: out ? (out.status === "active" ? "following" : "requested") : "none",
    bell: out?.notify_bell === 1,
    self: viewer === target,
  });
});

function listCursor(raw: string | undefined): [number, number] | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(atob(raw.replace(/-/g, "+").replace(/_/g, "/")));
    if (Array.isArray(v) && Number.isInteger(v[0]) && Number.isInteger(v[1])) return [v[0], v[1]];
  } catch {}
  throw new ApiException("bad_request", "Invalid cursor");
}
const encodeList = (t: number, id: number) =>
  btoa(JSON.stringify([t, id]))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** Can `viewer` see `target`'s followers (or following) list? */
async function listVisible(
  c: C,
  target: string,
  viewer: string | undefined,
  which: "followers" | "following",
): Promise<boolean> {
  if (viewer === target) return true;
  const p: Privacy = await getPrivacy(c.env, target);
  if (which === "followers" ? !p.showFollowers : !p.showFollowing) return false;
  if (p.approveFollowers) {
    return viewer ? isFollowing(c.env, viewer, target) : false;
  }
  return true;
}

for (const which of ["followers", "following"] as const) {
  describeRoute({
    method: "get",
    path: `/api/v1/players/{handle}/${which}`,
    summary: which === "followers" ? "Who follows this player" : "Who this player follows",
    tags: ["social"],
  });
  social.get(`/players/:handle/${which}`, flagOn, async (c) => {
    localLimit(`social-read:${c.req.header("cf-connecting-ip") ?? "local"}`, 120, 60);
    const viewer = await viewerOf(c);
    const target = await targetOf(c, c.req.param("handle"), viewer);
    const cursor = listCursor(c.req.query("cursor"));
    await assertProfileOpen(c, target, viewer);
    // A hidden list reads like a missing player: no count, no "hidden" flag to tell them apart.
    if (!(await listVisible(c, target, viewer, which))) {
      throw new ApiException("not_found", NOT_AVAILABLE);
    }
    const counts = await countsOf(c, target);
    const count = which === "followers" ? counts.followers : counts.following;
    const [mine, other] =
      which === "followers" ? ["followee", "follower"] : ["follower", "followee"];
    const { results } = await c.env.DB.prepare(
      `SELECT id, ${other} AS wallet, created_at FROM follows
       WHERE ${mine} = ? AND status = 'active'
         ${cursor ? "AND (created_at < ? OR (created_at = ? AND id < ?))" : ""}
       ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
      .bind(target, ...(cursor ? [cursor[0], cursor[0], cursor[1]] : []), LIST_PAGE + 1)
      .all<{ id: number; wallet: string; created_at: number }>();
    const page = results.slice(0, LIST_PAGE);
    const last = page[page.length - 1];
    const nextCursor =
      results.length > LIST_PAGE && last ? encodeList(last.created_at, last.id) : null;
    const blocked = viewer ? await safety.blockedSet(c.env, viewer) : new Set<string>();
    const shown = page.filter((r) => !blocked.has(r.wallet));
    const wallets = shown.map((r) => r.wallet);
    const [cards, flags] = await Promise.all([
      profiles.getProfileCards(c.env, wallets, viewer),
      viewerFlags(c, viewer, wallets),
    ]);
    return c.json({
      items: shown.map((r) => ({
        player: cards.get(r.wallet),
        // The follow button needs a target; a hidden wallet without a handle has none.
        target: cards.get(r.wallet)?.handle ?? cards.get(r.wallet)?.wallet ?? null,
        you: flags.get(r.wallet) ?? "none",
        isYou: r.wallet === viewer,
        since: r.created_at,
      })),
      nextCursor,
      count,
      hidden: false,
    });
  });
}

/** "You follow them" flags for one page, in one query. */
async function viewerFlags(c: C, viewer: string | undefined, wallets: string[]) {
  const out = new Map<string, "following" | "requested">();
  if (!viewer || !wallets.length) return out;
  const { results } = await c.env.DB.prepare(
    `SELECT followee, status FROM follows WHERE follower = ?
       AND followee IN (${wallets.map(() => "?").join(",")})`,
  )
    .bind(viewer, ...wallets.slice(0, 98))
    .all<{ followee: string; status: string }>();
  for (const r of results) out.set(r.followee, r.status === "active" ? "following" : "requested");
  return out;
}

// ---------------------------------------------------------------------------------------------
// Feed

async function etagOf(body: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return `W/"${[...new Uint8Array(d).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("")}"`;
}

function feedJson(c: C, body: string, etag: string) {
  c.header("cache-control", "private, no-store");
  c.header("etag", etag);
  if (c.req.header("if-none-match") === etag) return c.body(null, 304);
  return c.body(body, 200, { "content-type": "application/json" });
}

describeRoute({
  method: "get",
  path: "/api/v1/feed",
  summary: "What the players you follow did in the last 72 hours",
  tags: ["social"],
  auth: true,
});
social.get("/feed", flagOn, requireSession, async (c) => {
  localLimit(`feed:${me(c)}`, 30, 60);
  const raw = c.req.query("cursor");
  const cursor = decodeCursor(raw);
  if (cursor === null) throw new ApiException("bad_request", "Invalid cursor");
  const actors = await feedActors(c.env, me(c));
  const page = await readActivities(c.env, actors, cursor);
  const body = JSON.stringify({
    items: await toItems(c.env, page.rows, me(c)),
    nextCursor: page.nextCursor,
    following: actors.length,
  });
  return feedJson(c, body, await etagOf(body));
});

describeRoute({
  method: "get",
  path: "/api/v1/feed/communities",
  summary: "Recent posts from communities the players you follow belong to",
  tags: ["social"],
  auth: true,
});
social.get("/feed/communities", flagOn, requireSession, async (c) => {
  c.header("cache-control", "private, no-store");
  localLimit(`feed:${me(c)}`, 30, 60);
  const actors = (await feedActors(c.env, me(c))).slice(0, 100);
  const byWallet = actors.length ? await communityFeed.communityIdsOf(c.env, actors) : new Map();
  // Communities with the most followed members first, at most 50 scopes a request.
  const weight = new Map<string, number>();
  for (const ids of byWallet.values())
    for (const id of ids) weight.set(id, (weight.get(id) ?? 0) + 1);
  const scopes = [...weight]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 50)
    .map(([id]) => `community:${id}`);
  if (!scopes.length) return c.json({ items: [], nextCursor: null });
  const page = await communityFeed.scopedRecentPosts(c.env, {
    scopes,
    viewer: me(c),
    cursor: c.req.query("cursor") || undefined,
    limit: 20,
  });
  return c.json(page);
});

// ---------------------------------------------------------------------------------------------
// Discovery

describeRoute({
  method: "get",
  path: "/api/v1/discover/players",
  summary: "Popular players: most followers gained in 7 days (rebuilt nightly)",
  tags: ["social"],
});
social.get("/discover/players", flagOn, async (c) => {
  c.header("cache-control", "private, no-store");
  localLimit(`social-read:${c.req.header("cf-connecting-ip") ?? "local"}`, 120, 60);
  const viewer = await viewerOf(c);
  const blocked = viewer ? await safety.blockedSet(c.env, viewer) : new Set<string>();
  const rows = (await discoveryList(c.env, 50)).filter((r) => !blocked.has(r.wallet));
  const wallets = rows.map((r) => r.wallet);
  const [cards, flags] = await Promise.all([
    profiles.getProfileCards(c.env, wallets, viewer, true),
    viewerFlags(c, viewer, wallets),
  ]);
  const eligibleRows = rows.filter(({ wallet }) => {
    const card = cards.get(wallet);
    return card && !card.walletHidden && !card.private && !card.hideFromBoards;
  });
  return c.json({
    items: eligibleRows.map((r) => ({
      rank: r.rank,
      player: cards.get(r.wallet),
      target: cards.get(r.wallet)?.handle ?? cards.get(r.wallet)?.wallet ?? null,
      followers: r.followers,
      gained7d: r.gained_7d,
      calls: r.calls,
      accuracy: r.accuracy,
      you: viewer === r.wallet ? "self" : (flags.get(r.wallet) ?? "none"),
    })),
  });
});

describeRoute({
  method: "get",
  path: "/api/v1/discover/suggested",
  summary: "Players you might follow: followed by people you follow, then popular ones",
  tags: ["social"],
  auth: true,
});
social.get("/discover/suggested", flagOn, requireSession, async (c) => {
  c.header("cache-control", "private, no-store");
  localLimit(`feed:${me(c)}`, 30, 60);
  const suggested = await suggestionsFor(c.env, me(c));
  const cards = await profiles.getProfileCards(
    c.env,
    suggested.map((s) => s.wallet),
    me(c),
    true,
  );
  // Same rule as /discover/players, applied to the fresh cards as a last check.
  const list = suggested.filter(({ wallet }) => {
    const card = cards.get(wallet);
    return card && !card.walletHidden && !card.private && !card.hideFromBoards;
  });
  return c.json({
    items: list.map((s) => ({
      player: cards.get(s.wallet),
      target: cards.get(s.wallet)?.handle ?? cards.get(s.wallet)?.wallet ?? null,
      shared: s.shared,
    })),
  });
});

// ---------------------------------------------------------------------------------------------
// Privacy

describeRoute({
  method: "get",
  path: "/api/v1/me/privacy",
  summary: "Your privacy settings",
  tags: ["social"],
  auth: true,
});
social.get("/me/privacy", flagOn, requireSession, async (c) => {
  forgetWallet(me(c));
  return c.json(await getPrivacy(c.env, me(c)));
});

describeRoute({
  method: "put",
  path: "/api/v1/me/privacy",
  summary: "Change any privacy setting",
  tags: ["social"],
  auth: true,
  body: privacyUpdateSchema,
});
social.put("/me/privacy", flagOn, requireSession, jsonBody(privacyUpdateSchema), async (c) => {
  const wallet = me(c);
  await rateLimit(c.env, `privacy:${wallet}`, 30, 3600);
  forgetWallet(wallet);
  const next: Privacy = { ...(await getPrivacy(c.env, wallet)), ...c.req.valid("json") };
  const db = c.env.DB;
  const stmts = [
    db
      .prepare(
        `INSERT INTO privacy_settings (wallet, approve_followers, show_followers, show_following,
           show_activity, dm, appear_in_suggestions, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(wallet) DO UPDATE SET approve_followers = excluded.approve_followers,
           show_followers = excluded.show_followers, show_following = excluded.show_following,
           show_activity = excluded.show_activity, dm = excluded.dm,
           appear_in_suggestions = excluded.appear_in_suggestions, updated_at = excluded.updated_at`,
      )
      .bind(
        wallet,
        Number(next.approveFollowers),
        Number(next.showFollowers),
        Number(next.showFollowing),
        Number(next.showActivity),
        next.dm,
        Number(next.appearInSuggestions),
        Math.floor(Date.now() / 1000),
      ),
  ];
  // Activity off: what's stored goes too (it stays on chain, but not in anyone's feed).
  if (!next.showActivity)
    stmts.push(db.prepare("DELETE FROM activities WHERE actor = ?").bind(wallet));
  await db.batch(stmts);
  forgetWallet(wallet);
  return c.json(next);
});

// ---------------------------------------------------------------------------------------------
// Mutes (silent: the muted wallet is never told)

describeRoute({
  method: "get",
  path: "/api/v1/mutes",
  summary: "Players you muted",
  tags: ["social"],
  auth: true,
});
social.get("/mutes", flagOn, requireSession, async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT muted, scope, created_at FROM mutes WHERE muter = ? ORDER BY created_at DESC LIMIT 500",
  )
    .bind(me(c))
    .all<{ muted: string; scope: string; created_at: number }>();
  const cards = await profiles.getProfileCards(
    c.env,
    results.map((r) => r.muted),
    me(c),
  );
  return c.json({
    items: results.map((r) => ({
      target: cards.get(r.muted)?.handle ?? cards.get(r.muted)?.wallet ?? null,
      player: cards.get(r.muted),
      scope: r.scope,
      since: r.created_at,
    })),
  });
});

const MuteBody = z.object({ scope: z.enum(MUTE_SCOPES).default("all") });
describeRoute({
  method: "post",
  path: "/api/v1/mutes/{target}",
  summary: "Mute a player: feed only, or feed, replies and notifications",
  tags: ["social"],
  auth: true,
  body: MuteBody,
});
social.post("/mutes/:target", flagOn, requireSession, jsonBody(MuteBody), async (c) => {
  const target = await profiles.resolve(c.env, c.req.param("target"));
  if (!target) throw new ApiException("not_found", NOT_AVAILABLE);
  if (target === me(c)) throw new ApiException("bad_request", "You can't mute yourself");
  await rateLimit(c.env, `mute:${me(c)}`, 60, 3600);
  const { scope } = c.req.valid("json");
  await c.env.DB.prepare(
    `INSERT INTO mutes (muter, muted, scope, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(muter, muted) DO UPDATE SET scope = excluded.scope`,
  )
    .bind(me(c), target, scope, Math.floor(Date.now() / 1000))
    .run();
  return c.json({ muted: true, scope });
});

describeRoute({
  method: "delete",
  path: "/api/v1/mutes/{target}",
  summary: "Unmute a player",
  tags: ["social"],
  auth: true,
});
social.delete("/mutes/:target", flagOn, requireSession, async (c) => {
  const target = await profiles.resolve(c.env, c.req.param("target"));
  if (!target) throw new ApiException("not_found", NOT_AVAILABLE);
  await c.env.DB.prepare("DELETE FROM mutes WHERE muter = ? AND muted = ?")
    .bind(me(c), target)
    .run();
  return c.json({ muted: false });
});
