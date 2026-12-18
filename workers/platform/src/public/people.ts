// Owned by workstream: public-api. GET /api/v1/public/profiles/:handle, /profiles/:handle/stats and
// /leaderboards/:board. People are looked up by handle only: an address lookup would let a caller
// tie a hidden wallet to its handle. Private profiles are a plain 404.
import { zBoard, zBoardQuery, zProfile, zStats } from "@safecrack/shared/public-api";
import {
  SANDBOX_PEOPLE,
  sandboxBoard,
  sandboxProfile,
  sandboxStats,
} from "@safecrack/shared/public-fixtures";
import { HANDLE_PATTERN } from "@safecrack/shared/handles";
import { Hono } from "hono";
import { canReadAccess, communityAccess } from "../communities/policy";
import { EARLIEST, parsePeriod } from "../leaderboards/periods";
import { METRICS, type Metric } from "../leaderboards/ranking";
import { SCOPE_RE } from "../leaderboards/rebuild";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { queryParams } from "../lib/validate";
import { getProfileCards } from "../profiles/cards";
import { canView, canViewChainActivity, targetByHandle } from "../profiles/store";
import { decodeCursor, encodeCursor, nowSecs, readBoard } from "../routes/leaderboards";
import { publicRoute } from "./auth";
import { describePublic } from "./describe";
import { sendJson } from "./respond";
import { boardOf, profileOf, statsOf } from "./serialize";
import type { PublicBindings } from "./types";

export const people = new Hono<PublicBindings>();

const PROFILE = { scope: "profiles:read", group: "profiles", anonymous: true } as const;
const STATS = { scope: "stats:read", group: "profiles", anonymous: true } as const;
const BOARD = { scope: "leaderboards:read", group: "leaderboards", anonymous: true } as const;

const notFound = () => new ApiException("not_found", "Not available");

/**
 * The profile behind a handle, as an anonymous viewer sees it. Missing, private and badly
 * shaped handles all answer the same 404, so the answer says nothing about which it was.
 */
async function profileFor(env: Pick<Env, "DB">, raw: string) {
  const handle = raw.toLowerCase();
  if (!HANDLE_PATTERN.test(handle)) throw notFound();
  const t = await targetByHandle(env.DB, handle);
  if (!t || !canView(t, undefined)) throw notFound();
  const cards = await getProfileCards(env, [t.wallet], undefined);
  const card = cards.get(t.wallet);
  if (!card) throw notFound();
  return { t, card };
}

const sandboxPerson = (handle: string) => {
  if (!SANDBOX_PEOPLE.some((p) => p.handle === handle.toLowerCase())) throw notFound();
  return handle.toLowerCase();
};

describePublic({
  path: "/profiles/:handle",
  summary: "A player's public profile",
  description:
    "Looked up by handle. A player who made the profile private answers 404. `person.wallet` is null when the player hid it.",
  ...PROFILE,
  response: zProfile,
  example: sandboxProfile("sandbox_ana"),
});
people.get("/public/profiles/:handle", publicRoute(PROFILE), async (c) => {
  const handle = c.req.param("handle");
  if (c.get("sandbox")) {
    const p = sandboxProfile(sandboxPerson(handle));
    return sendJson(c, p, "warm");
  }
  const { t, card } = await profileFor(c.env, handle);
  return sendJson(c, profileOf(card, t.profile), "warm");
});

describePublic({
  path: "/profiles/:handle/stats",
  summary: "A player's accuracy, streaks and totals",
  description:
    "`stats` is null when the player hid their wallet: chain-derived numbers could be matched back to it.",
  ...STATS,
  response: zStats,
  example: sandboxStats("sandbox_ana"),
});
people.get("/public/profiles/:handle/stats", publicRoute(STATS), async (c) => {
  const handle = c.req.param("handle");
  if (c.get("sandbox")) return sendJson(c, sandboxStats(sandboxPerson(handle)), "warm");
  const { t } = await profileFor(c.env, handle);
  const shown = canViewChainActivity(t, undefined) ? t.stats : null;
  return sendJson(c, statsOf(shown?.summary ?? null, shown?.updated_at ?? null), "warm");
});

// ---------------------------------------------------------------------------------------------
// Boards

const BoardQuery = zBoardQuery;

describePublic({
  path: "/leaderboards/:board",
  summary: "A leaderboard page",
  description:
    "`board` is `global` or `community:<id>` (public communities). Players who opted out of boards are left out; a private profile shows its numbers without a name.",
  ...BOARD,
  query: BoardQuery,
  response: zBoard,
  example: sandboxBoard("global", "accuracy"),
});
people.get(
  "/public/leaderboards/:board",
  publicRoute(BOARD),
  queryParams(BoardQuery),
  async (c) => {
    const board = c.req.param("board");
    if (board !== "global" && !SCOPE_RE.test(board))
      throw new ApiException("bad_request", "Unknown board");
    const q = c.req.valid("query");
    if (c.get("sandbox")) return sendJson(c, sandboxBoard(board, q.metric), "warm");
    const now = nowSecs();
    const period = parsePeriod(q.period, now);
    if (!period || period.end <= EARLIEST || period.start > now) {
      throw new ApiException("bad_request", "Unknown period");
    }
    if (q.metric === "improved" && period.kind === "all") {
      throw new ApiException("bad_request", "improved needs a day, week or month");
    }
    if (!METRICS.includes(q.metric as Metric))
      throw new ApiException("bad_request", "Unknown metric");
    if (board.startsWith("community:")) {
      // Anonymous viewer: only public, live communities have a public board.
      const access = await communityAccess(c.env, board.slice("community:".length), null);
      if (!canReadAccess(access)) throw new ApiException("not_found", "Not available");
    } else if (board !== "global") {
      // tournament: and team: boards are not wired to the public API yet.
      throw new ApiException("not_found", "Not available");
    }
    const after = decodeCursor(q.cursor);
    if (after === null) throw new ApiException("bad_request", "Invalid cursor");
    const got = await readBoard(c.env.DB, board, period, q.metric as Metric, q.limit, after, now);
    const cards = await getProfileCards(
      c.env,
      got.rows.map((r) => r.wallet),
      undefined,
    );
    const body = boardOf(board, got, cards, got.next ? encodeCursor(got.next) : null);
    return sendJson(c, body, "warm");
  },
);
