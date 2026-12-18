// Community tournaments (F5.3.23, F5.6.01). A community owner or admin makes a draft tournament
// with the community's own members as entrants. It is unfunded (points, badges and standings, no
// cash prize) until a sponsor funds an escrow through scripts/create-tournament.mjs. Anti-spam:
// the community needs 5 members and 3 days of age, and at most 3 community tournaments run at once.
// The title and description go through the content check: `block` is refused, `hold` stores the
// tournament hidden (only its author sees it, the job never opens it) and reports it to the
// moderators.
import {
  defaultRegisterUntil,
  DEFAULT_PRIZE_SHARES,
  type CreateCommunityTournament,
  rulesFor,
  TOURNAMENT_LIMITS,
} from "@safecrack/shared";
import { communityAccess } from "../communities/policy";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { checkContent, reportHeld } from "../safety";

const DAY = 86_400;
const MAX_DURATION = 14 * DAY;
const MIN_DURATION = 3_600;

const slug = (n: number) => n.toString(36).padStart(7, "0").slice(-7);

/** Throws a 4xx the community's staff can act on. Returns the new tournament id. */
export async function createCommunityTournament(
  env: Env,
  communityId: string,
  actor: string,
  input: Pick<CreateCommunityTournament, "title" | "startsAt" | "endsAt"> &
    Partial<Pick<CreateCommunityTournament, "description" | "entry" | "rules">>,
  now = Math.floor(Date.now() / 1000),
): Promise<string> {
  const access = await communityAccess(env, communityId, actor);
  if (!access.exists || access.archived || (access.role !== "owner" && access.role !== "admin")) {
    // Same answer for "no such community" and "not your community".
    throw new ApiException(
      "forbidden",
      "Only the community's owner or an admin can create a tournament",
    );
  }
  if (input.startsAt < now + 3_600 || input.startsAt > now + 90 * DAY) {
    throw new ApiException("bad_request", "Pick a start between one hour and 90 days from now");
  }
  const length = input.endsAt - input.startsAt;
  if (length < MIN_DURATION || length > MAX_DURATION) {
    throw new ApiException("bad_request", "A community tournament lasts from one hour to 14 days");
  }
  const c = await env.DB.prepare(
    "SELECT member_count AS members, created_at AS createdAt FROM communities WHERE id = ?1",
  )
    .bind(communityId)
    .first<{ members: number; createdAt: number }>();
  if (
    !c ||
    c.members < TOURNAMENT_LIMITS.communityMinMembers ||
    now - c.createdAt < TOURNAMENT_LIMITS.communityMinAgeDays * DAY
  ) {
    throw new ApiException(
      "forbidden",
      `A community needs ${TOURNAMENT_LIMITS.communityMinMembers} members and ${TOURNAMENT_LIMITS.communityMinAgeDays} days of history to host a tournament`,
    );
  }
  const verdict = await checkContent(env, {
    wallet: actor,
    scope: { kind: "community", id: communityId },
    kind: "community",
    text: `${input.title}\n${input.description ?? ""}`,
  });
  if (verdict.verdict === "block")
    throw new ApiException("bad_request", "That text can't be posted");
  const held = verdict.verdict === "hold";

  const id = `com-${slug(now)}${slug(Math.floor(Math.random() * 36 ** 7))}`.slice(0, 24);
  const rules = { ...(input.rules ?? rulesFor("community")), bestRounds: null };
  const entry = { ...(input.entry ?? {}), communityId };
  // The cap is in the insert, so two creators racing can't both take the last place.
  const res = await env.DB.prepare(
    `INSERT INTO tournaments (id, kind, title, description, status, starts_at, ends_at, register_until,
       rules, entry, prize_shares, organizer, community_id, created_at, updated_at, held)
     SELECT ?1, 'community', ?2, ?3, 'draft', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, ?14
      WHERE (SELECT COUNT(*) FROM tournaments WHERE community_id = ?11
               AND status IN ('draft', 'open', 'live', 'scoring')) < ?13`,
  )
    .bind(
      id,
      input.title,
      input.description ?? "",
      input.startsAt,
      input.endsAt,
      entry.registerUntil ?? defaultRegisterUntil(input.startsAt, input.endsAt),
      JSON.stringify(rules),
      JSON.stringify(entry),
      JSON.stringify(DEFAULT_PRIZE_SHARES),
      actor,
      communityId,
      now,
      TOURNAMENT_LIMITS.communityActive,
      held ? 1 : 0,
    )
    .run();
  if (res.meta.changes === 0) {
    throw new ApiException(
      "conflict",
      `A community can have ${TOURNAMENT_LIMITS.communityActive} tournaments at once`,
    );
  }
  if (held) {
    await reportHeld(env, {
      kind: "community",
      id: `tournament:${id}`,
      scope: { kind: "community", id: communityId },
      author: actor,
      text: `${input.title}\n${input.description ?? ""}`,
      labels: verdict.labels,
    });
  }
  return id;
}
