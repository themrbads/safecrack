// Owned by workstream: spectator-events (ADR 0025). /api/v1/community-challenges/*.
// Flag: anything but FEATURE_COMMUNITY_CHALLENGES=on turns every route into a 404. Reads take an
// optional session; writes require one. Lists carry profile cards only, never a wallet.
import {
  CHALLENGE_PRESETS,
  createChallengeBody,
  joinChallengeBody,
} from "@safecrack/shared/community-challenges";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { requireSession } from "../auth/session";
import { challengeView, summaries } from "../community-challenges/view";
import {
  CHALLENGE_COLS,
  type ChallengeRow,
  challengeById,
  ID_RE,
  nowSecs,
  type SideRow,
  sidesOf,
} from "../community-challenges/store";
import { communityAccess } from "../community-challenges/deps";
import {
  answerInvite,
  cancelChallenge,
  createChallenge,
  joinChallenge,
} from "../community-challenges/store";
import { canReadAccess } from "../communities/policy";
import { communityBySlug } from "../communities/store";
import { viewerOf } from "../communities/viewer";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { rateLimit } from "../lib/rate-limit";
import { jsonBody } from "../lib/validate";

export const communityChallenges = new Hono<AppBindings>();
type C = Context<AppBindings>;

const flag: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (c.env.FEATURE_COMMUNITY_CHALLENGES !== "on")
    throw new ApiException("not_found", "Route not found");
  await next();
};
communityChallenges.use("/community-challenges", flag);
communityChallenges.use("/community-challenges/*", flag);

const me = (c: C) => c.get("wallet") as string;
const notAvailable = () => new ApiException("not_found", "Not available");
const defer = (c: C) => (p: Promise<unknown>) => c.executionCtx.waitUntil(p.catch(() => {}));
const doc = (
  method: "get" | "post",
  path: string,
  summary: string,
  extra: { auth?: boolean } = {},
) =>
  describeRoute({
    method,
    path: `/api/v1/community-challenges${path}`,
    summary,
    tags: ["community-challenges"],
    ...extra,
  });

/** A challenge a viewer may see: not a pending invitation (managers only), not a private community's. */
async function visible(
  c: C,
  row: ChallengeRow,
  sides: SideRow[],
  viewer: string | null,
): Promise<boolean> {
  const access = await Promise.all(
    [...new Set([row.host_community, ...sides.map((s) => s.community_id)])].map((id) =>
      communityAccess(c.env, id, viewer),
    ),
  );
  const manages = access.some((a) => a.role === "owner" || a.role === "admin");
  if (row.status === "invited") return manages;
  return manages || access.some((a) => canReadAccess(a));
}

async function load(c: C, viewer: string | null) {
  const id = c.req.param("id") ?? "";
  if (!ID_RE.test(id)) throw notAvailable();
  const row = await challengeById(c.env, id);
  if (!row) throw notAvailable();
  const sides = await sidesOf(c.env, id);
  if (!(await visible(c, row, sides, viewer))) throw notAvailable();
  return { row, sides };
}

doc("get", "/presets", "The kinds of community challenge and their rules in plain words");
communityChallenges.get("/community-challenges/presets", (c) => {
  c.header("cache-control", "public, max-age=300");
  return c.json({ presets: Object.values(CHALLENGE_PRESETS) });
});

doc("get", "", "A community's challenges (?community=<slug>): live and finished");
communityChallenges.get("/community-challenges", async (c) => {
  const viewer = await viewerOf(c);
  const community = await communityBySlug(c.env, c.req.query("community") ?? "");
  if (!community) throw notAvailable();
  const access = await communityAccess(c.env, community.id, viewer);
  if (!canReadAccess(access)) throw notAvailable();
  const { results } = await c.env.DB.prepare(
    `SELECT ${CHALLENGE_COLS} FROM cc_challenges
      WHERE status IN ('live', 'final')
        AND (host_community = ?1 OR id IN (SELECT challenge FROM cc_sides WHERE community_id = ?1 AND invite = 'accepted'))
      ORDER BY (status = 'live') DESC, created_at DESC LIMIT 30`,
  )
    .bind(community.id)
    .all<ChallengeRow>();
  c.header("cache-control", viewer ? "private, max-age=15" : "public, max-age=30");
  return c.json({ challenges: await summaries(c.env, results) });
});

doc("get", "/invitations", "Challenges your communities were invited to (owner or admin)", {
  auth: true,
});
communityChallenges.get("/community-challenges/invitations", requireSession, async (c) => {
  const now = nowSecs();
  const { results } = await c.env.DB.prepare(
    `SELECT s.challenge AS challenge, s.community_id AS community, s.invite_expires_at AS expires
       FROM cc_sides s JOIN community_members m
         ON m.community_id = s.community_id AND m.wallet = ?1 AND m.status = 'active'
        AND m.role IN ('owner', 'admin')
      WHERE s.invite = 'invited' AND s.invite_expires_at > ?2
      ORDER BY s.invite_expires_at LIMIT 20`,
  )
    .bind(me(c), now)
    .all<{ challenge: string; community: string; expires: number }>();
  const rows = (
    await c.env.DB.batch(
      results.map((r) =>
        c.env.DB.prepare(`SELECT ${CHALLENGE_COLS} FROM cc_challenges WHERE id = ?1`).bind(
          r.challenge,
        ),
      ),
    )
  ).flatMap((r) => (r.results ?? []) as unknown as ChallengeRow[]);
  const list = await summaries(c.env, rows);
  const comm = new Map<string, { id: string; slug: string; name: string }>();
  if (results.length) {
    const ids = results.map((r) => r.community);
    const { results: cs } = await c.env.DB.prepare(
      `SELECT id, slug, name FROM communities WHERE id IN (${ids.map(() => "?").join(",")})`,
    )
      .bind(...ids)
      .all<{ id: string; slug: string; name: string }>();
    for (const x of cs) comm.set(x.id, x);
  }
  c.header("cache-control", "private, no-store");
  return c.json({
    invitations: list.map((s) => {
      const r = results.find((x) => x.challenge === s.id);
      return { ...s, expiresAt: r?.expires, forCommunity: r ? comm.get(r.community) : undefined };
    }),
  });
});

doc("get", "/me", "Challenges you play in", { auth: true });
communityChallenges.get("/community-challenges/me", requireSession, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT ${CHALLENGE_COLS.split(",")
      .map((x) => `c.${x.trim()}`)
      .join(", ")} FROM cc_participants p
       JOIN cc_challenges c ON c.id = p.challenge
      WHERE p.wallet = ?1 ORDER BY c.created_at DESC LIMIT 20`,
  )
    .bind(me(c))
    .all<ChallengeRow>();
  c.header("cache-control", "private, no-store");
  return c.json({ challenges: await summaries(c.env, results) });
});

doc("post", "", "Start a challenge for a community you own or administer", { auth: true });
communityChallenges.post(
  "/community-challenges",
  requireSession,
  jsonBody(createChallengeBody),
  async (c) => {
    await rateLimit(c.env, `cc:create:${me(c)}`, 10, 60);
    const made = await createChallenge(c.env, me(c), c.req.valid("json"), nowSecs(), defer(c));
    return c.json(made, 201);
  },
);

doc("get", "/{id}", "One challenge: rules, sides, scores and top players (cards only)");
communityChallenges.get("/community-challenges/:id", async (c) => {
  const viewer = await viewerOf(c);
  const { row, sides } = await load(c, viewer);
  const view = await challengeView(c.env, row, sides, viewer);
  c.header("cache-control", viewer ? "private, max-age=10" : "public, max-age=20");
  return c.json(view);
});

doc("post", "/{id}/join", "Join a live challenge for your side (once)", { auth: true });
communityChallenges.post(
  "/community-challenges/:id/join",
  requireSession,
  jsonBody(joinChallengeBody),
  async (c) => {
    await rateLimit(c.env, `cc:join:${me(c)}`, 20, 60);
    const { row, sides } = await load(c, me(c));
    const joined = await joinChallenge(c.env, me(c), row, sides, c.req.valid("json"), nowSecs());
    return c.json(joined);
  },
);

for (const [verb, accept] of [
  ["accept", true],
  ["decline", false],
] as const) {
  doc(
    "post",
    `/{id}/${verb}`,
    `${accept ? "Accept" : "Decline"} an invitation for your community`,
    {
      auth: true,
    },
  );
  communityChallenges.post(`/community-challenges/:id/${verb}`, requireSession, async (c) => {
    await rateLimit(c.env, `cc:answer:${me(c)}`, 20, 60);
    const { row, sides } = await load(c, me(c));
    const status = await answerInvite(c.env, me(c), row, sides, accept, nowSecs(), defer(c));
    return c.json({ status });
  });
}

doc("post", "/{id}/cancel", "Call off a challenge you host", { auth: true });
communityChallenges.post("/community-challenges/:id/cancel", requireSession, async (c) => {
  await rateLimit(c.env, `cc:cancel:${me(c)}`, 20, 60);
  const { row } = await load(c, me(c));
  await cancelChallenge(c.env, me(c), row, nowSecs());
  return c.json({ status: "cancelled" });
});
