// Owned by workstream: public-api. GET /api/v1/public/communities, /communities/:slug and the
// tournament routes. Only public, live communities are visible; a private, archived or removed
// one answers the same 404 as one that never existed.
import {
  pageOf,
  zCommunity,
  zCommunityDetail,
  zCommunityQuery,
  zTournament,
  zTournamentDetail,
  zTournamentQuery,
} from "@safecrack/shared/public-api";
import { SANDBOX_COMMUNITIES, SANDBOX_TOURNAMENTS } from "@safecrack/shared/public-fixtures";
import { Hono } from "hono";
import { COMMUNITY_TAG_IDS, type CommunityTag } from "@safecrack/shared/communities";
import { discover } from "../communities/discovery";
import { communityBySlug, SYSTEM_OWNER } from "../communities/store";
import { ApiException } from "../lib/errors";
import { queryParams } from "../lib/validate";
import { getProfileCards } from "../profiles/cards";
import { publicRoute } from "./auth";
import { describePublic } from "./describe";
import { communityDetailOf, personOf } from "./serialize";
import { sendJson } from "./respond";
import type { PublicBindings } from "./types";

export const community = new Hono<PublicBindings>();

const COMMUNITY = { scope: "communities:read", group: "communities", anonymous: true } as const;
const TOURNAMENT = { scope: "tournaments:read", group: "tournaments", anonymous: true } as const;

/** The list view of a community: the detail without rules, dates and owner. */
const listItem = ({
  rules,
  createdAt,
  lastActiveAt,
  owner,
  ...s
}: (typeof SANDBOX_COMMUNITIES)[number]) => s;

const notAvailable = () => new ApiException("not_found", "Not available");
const SLUG = /^[a-z0-9_-]{1,64}$/;

describePublic({
  path: "/communities",
  summary: "Public communities",
  description:
    "`mode` is trending (default fallback popular), popular or creators. Up to `limit` communities, one page.",
  ...COMMUNITY,
  query: zCommunityQuery,
  response: pageOf(zCommunity),
  example: { data: SANDBOX_COMMUNITIES.map(listItem), next: null },
});
community.get(
  "/public/communities",
  publicRoute(COMMUNITY),
  queryParams(zCommunityQuery),
  async (c) => {
    const q = c.req.valid("query");
    if (q.tag && !(COMMUNITY_TAG_IDS as string[]).includes(q.tag)) {
      throw new ApiException("bad_request", "Unknown tag");
    }
    if (c.get("sandbox")) {
      return sendJson(
        c,
        {
          data: SANDBOX_COMMUNITIES.slice(0, q.limit).map((s) => zCommunity.parse(listItem(s))),
          next: null,
        },
        "warm",
      );
    }
    // Anonymous viewer: discover() never returns private or archived communities.
    const found = await discover(c.env, q.mode, null, {
      q: q.q,
      tag: q.tag as CommunityTag | undefined,
    });
    const data = found.communities.slice(0, q.limit).map((s) =>
      zCommunity.parse({
        id: s.id,
        slug: s.slug,
        name: s.name,
        description: s.description,
        image: s.image,
        joinMode: s.joinMode,
        tags: s.tags,
        kind: s.kind,
        verifiedCreator: s.verifiedCreator,
        memberCount: s.memberCount,
      }),
    );
    return sendJson(c, { data, next: null }, "warm");
  },
);

describePublic({
  path: "/communities/:slug",
  summary: "One public community",
  ...COMMUNITY,
  response: zCommunityDetail,
  example: SANDBOX_COMMUNITIES[0],
});
community.get("/public/communities/:slug", publicRoute(COMMUNITY), async (c) => {
  const slug = c.req.param("slug").toLowerCase();
  if (!SLUG.test(slug)) throw notAvailable();
  if (c.get("sandbox")) {
    const s = SANDBOX_COMMUNITIES.find((x) => x.slug === slug);
    if (!s) throw notAvailable();
    return sendJson(c, zCommunityDetail.parse(s), "warm");
  }
  const row = await communityBySlug(c.env, slug);
  if (row?.visibility !== "public" || row.archived_at !== null || row.removed_at !== null) {
    throw notAvailable();
  }
  let owner = null;
  if (row.owner !== SYSTEM_OWNER) {
    const card = (await getProfileCards(c.env, [row.owner], undefined)).get(row.owner);
    // A private profile has no public name, handle or avatar: no owner, as boardOf does.
    owner = card && !card.private ? personOf(card) : null;
  }
  return sendJson(c, communityDetailOf(row, owner), "warm");
});

// ---------------------------------------------------------------------------------------------
// Tournaments: a STUB. The tournaments feature is merged (migration 0026), but these routes are
// not wired to its tables yet: a live key always gets an empty list and a 404 on a detail, and
// only a sandbox key (sk_test_) sees fixtures. Wiring them means reading only public tournaments,
// behind the tournaments flag, with entrants through getProfileCards, so it needs its own PR.

describePublic({
  path: "/tournaments",
  summary: "Tournaments",
  description:
    "Not wired yet: live keys always get an empty list. Sandbox keys return sample tournaments.",
  ...TOURNAMENT,
  query: zTournamentQuery,
  response: pageOf(zTournament),
  example: {
    data: SANDBOX_TOURNAMENTS.map(({ description: _d, board: _b, ...t }) => t),
    next: null,
  },
});
community.get(
  "/public/tournaments",
  publicRoute(TOURNAMENT),
  queryParams(zTournamentQuery),
  async (c) => {
    const q = c.req.valid("query");
    if (c.get("sandbox")) {
      const rows = SANDBOX_TOURNAMENTS.filter((t) => !q.status || t.status === q.status).slice(
        0,
        q.limit,
      );
      return sendJson(c, { data: rows.map((t) => zTournament.parse(t)), next: null }, "warm");
    }
    return sendJson(c, { data: [], next: null }, "warm");
  },
);

describePublic({
  path: "/tournaments/:id",
  summary: "One tournament",
  description: "Not wired yet: live keys always get 404. Sandbox keys return sample tournaments.",
  ...TOURNAMENT,
  response: zTournamentDetail,
  example: SANDBOX_TOURNAMENTS[0],
});
community.get("/public/tournaments/:id", publicRoute(TOURNAMENT), async (c) => {
  const id = c.req.param("id");
  if (c.get("sandbox")) {
    const t = SANDBOX_TOURNAMENTS.find((x) => x.id === id);
    if (!t) throw notAvailable();
    return sendJson(c, zTournamentDetail.parse(t), "warm");
  }
  throw notAvailable();
});
