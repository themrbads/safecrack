// Owned by workstream: spectator-events (ADR 0025). Challenge rows: create, join, answer an
// invitation, cancel. Every guarded write is one statement or one D1 batch, so a double submit or
// two requests at once cannot get past a limit.
import {
  CHALLENGE_LIMITS,
  CHALLENGE_PRESETS,
  type ChallengeKind,
  type ChallengeStatus,
  type CreateChallengeBody,
  type JoinChallengeBody,
} from "@safecrack/shared/community-challenges";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import {
  assertAllowed,
  canInteract,
  canPostIn,
  communityAccess,
  notify,
  postSystemMessage,
  roomIdFor,
} from "./deps";

export interface ChallengeRow {
  id: string;
  kind: ChallengeKind;
  title: string;
  host_community: string;
  created_by: string;
  status: ChallengeStatus;
  days: number;
  starts_at: number;
  ends_at: number;
  cursor: string;
  tracked_at: number;
  winner: string | null;
  tie: number;
  finalized_at: number | null;
  announced_at: number | null;
  event_cursor: string;
  created_at: number;
  updated_at: number;
}

export interface SideRow {
  challenge: string;
  side: string;
  community_id: string;
  camp: string | null;
  invite: "accepted" | "invited" | "declined" | "expired";
  invited_by: string | null;
  accepted_by: string | null;
  invite_expires_at: number | null;
  answered_at: number | null;
  announced_at: number | null;
}

export const CHALLENGE_COLS = `id, kind, title, host_community, created_by, status, days, starts_at,
  ends_at, cursor, tracked_at, winner, tie, finalized_at, announced_at, event_cursor, created_at,
  updated_at`;

/** Participants one challenge takes (the free plan's D1 writes are the limit). */
export const PARTICIPANTS_MAX = 2_000;
/** Seconds after the window closes that the job keeps counting vaults that settle late. */
export const GRACE_SECS = 3_600;

export const nowSecs = () => Math.floor(Date.now() / 1000);
export const newChallengeId = (): string =>
  [...crypto.getRandomValues(new Uint8Array(6))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
export const ID_RE = /^[a-f0-9]{12}$/;

type Defer = (p: Promise<unknown>) => void;
const noDefer: Defer = (p) => void p.catch(() => {});

export async function challengeById(
  env: Pick<Env, "DB">,
  id: string,
): Promise<ChallengeRow | null> {
  if (!ID_RE.test(id)) return null;
  return env.DB.prepare(`SELECT ${CHALLENGE_COLS} FROM cc_challenges WHERE id = ?1`)
    .bind(id)
    .first<ChallengeRow>();
}

export async function sidesOf(env: Pick<Env, "DB">, id: string): Promise<SideRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM cc_sides WHERE challenge = ?1 ORDER BY side",
  )
    .bind(id)
    .all<SideRow>();
  return results;
}

const isAdminRole = (role: string | null | undefined) => role === "owner" || role === "admin";

/** Owners and admins of a community (who gets invitations): at most 10, never all members. */
async function staffOf(env: Pick<Env, "DB">, communityId: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT wallet FROM community_members
      WHERE community_id = ?1 AND status = 'active' AND role IN ('owner', 'admin') LIMIT 10`,
  )
    .bind(communityId)
    .all<{ wallet: string }>();
  return results.map((r) => r.wallet);
}

async function community(env: Pick<Env, "DB">, id: string) {
  return env.DB.prepare(
    `SELECT id, slug, name, owner, visibility, archived_at, removed_at FROM communities WHERE id = ?1`,
  )
    .bind(id)
    .first<{
      id: string;
      slug: string;
      name: string;
      owner: string;
      visibility: string;
      archived_at: number | null;
      removed_at: number | null;
    }>();
}

const NOT_FOUND = () => new ApiException("not_found", "Not available");

/** Creates a challenge for a community the caller owns or administers (F5.5.07). */
export async function createChallenge(
  env: Env,
  wallet: string,
  body: CreateChallengeBody,
  now: number = nowSecs(),
  defer: Defer = noDefer,
): Promise<{ id: string; status: ChallengeStatus }> {
  const preset = CHALLENGE_PRESETS[body.kind];
  if (!preset.available)
    throw new ApiException("conflict", "This kind of challenge is not open yet");
  const host = await community(env, body.community);
  if (!host || host.archived_at || host.removed_at) throw NOT_FOUND();
  const access = await communityAccess(env, host.id, wallet);
  if (!isAdminRole(access.role)) {
    // A stranger can't tell a private community from a missing one.
    if (host.visibility === "private" && !access.status) throw NOT_FOUND();
    throw new ApiException("forbidden", "Only the owner or an admin can start a challenge");
  }
  if (host.visibility !== "public")
    throw new ApiException("conflict", "Private communities can't run challenges yet");
  if (body.kind === "weekly" && body.days !== 7)
    throw new ApiException("bad_request", "A weekly challenge lasts 7 days");
  if (body.kind !== "versus" && body.opponent)
    throw new ApiException("bad_request", "Only a community versus challenge takes an opponent");

  const startsAt = body.startsAt ?? now;
  if (startsAt < now - 300 || startsAt > now + CHALLENGE_LIMITS.startAheadDays * 86_400)
    throw new ApiException("bad_request", "The start must be within the next 7 days");
  const start = Math.max(startsAt, now);
  const endsAt = start + body.days * 86_400;

  let opponent: Awaited<ReturnType<typeof community>> = null;
  if (body.kind === "versus") {
    if (!body.opponent || body.opponent === host.id)
      throw new ApiException("bad_request", "Pick another community to challenge");
    opponent = await community(env, body.opponent);
    if (
      !opponent ||
      opponent.archived_at ||
      opponent.removed_at ||
      opponent.visibility !== "public"
    )
      throw NOT_FOUND();
    // Between the two organizers: blocks and site-wide sanctions.
    assertAllowed(await canInteract(env, wallet, opponent.owner, "invite"));
  }

  const id = newChallengeId();
  const status: ChallengeStatus = body.kind === "versus" ? "invited" : "live";
  const day = now - (now % 86_400);
  const sides: [string, string, string | null, string, number | null, string | null][] = [];
  const accepted = (side: string, community_id: string, camp: string | null) =>
    sides.push([side, community_id, camp, "accepted", null, null]);
  if (body.kind === "camp") {
    accepted("a", host.id, "SOL");
    accepted("b", host.id, "BTC");
  } else if (body.kind === "versus") {
    accepted("a", host.id, null);
    sides.push([
      "b",
      (opponent as { id: string }).id,
      null,
      "invited",
      now + CHALLENGE_LIMITS.inviteTtlSecs,
      wallet,
    ]);
  } else accepted("a", host.id, null);

  // The two limits sit inside the INSERT, so two requests at once can't both pass them.
  const insert = env.DB.prepare(
    `INSERT INTO cc_challenges (id, kind, title, host_community, created_by, status, days, starts_at,
       ends_at, created_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10
      WHERE (SELECT COUNT(*) FROM cc_challenges WHERE host_community = ?4 AND created_at >= ?11) < ${CHALLENGE_LIMITS.createsPerDay}
        AND (SELECT COUNT(*) FROM cc_challenges WHERE host_community = ?4 AND status IN ('invited', 'live')) < ${CHALLENGE_LIMITS.liveMax}`,
  ).bind(
    id,
    body.kind,
    body.title.trim(),
    host.id,
    wallet,
    status,
    body.days,
    start,
    endsAt,
    now,
    day,
  );
  const sideInserts = sides.map(([side, cid, camp, invite, expires, by]) =>
    env.DB.prepare(
      `INSERT INTO cc_sides (challenge, side, community_id, camp, invite, invited_by, invite_expires_at,
         accepted_by, answered_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9 WHERE EXISTS (SELECT 1 FROM cc_challenges WHERE id = ?1)`,
    ).bind(
      id,
      side,
      cid,
      camp,
      invite,
      by,
      expires,
      invite === "accepted" ? wallet : null,
      invite === "accepted" ? now : null,
    ),
  );
  const [made] = await env.DB.batch([insert, ...sideInserts]);
  if (!made?.meta.changes)
    throw new ApiException(
      "rate_limited",
      `This community can start ${CHALLENGE_LIMITS.createsPerDay} challenges a day and run ${CHALLENGE_LIMITS.liveMax} at a time`,
    );

  if (opponent) {
    const to = opponent;
    defer(
      (async () => {
        for (const staff of await staffOf(env, to.id)) {
          await notify(env, {
            kind: "community_invite",
            to: staff,
            actor: wallet,
            ref: { type: "community_challenge", id },
            dedupeKey: `cc:${id}:invite`,
            data: { community: host.slug, communityId: host.id, name: body.title },
          });
        }
      })(),
    );
  } else {
    defer(announceStart(env, host.id, body.title, body.days));
  }
  return { id, status };
}

/** A pinned line in the community's chat when a challenge goes live (a no-op with chat off). */
export async function announceStart(
  env: Env,
  communityId: string,
  title: string,
  days: number,
): Promise<void> {
  try {
    await postSystemMessage(
      env,
      roomIdFor("community", communityId),
      `New challenge: ${title}. ${days} ${days === 1 ? "day" : "days"}. Join from the Challenges tab.`,
      { pinned: true },
    );
  } catch (err) {
    log("warn", "cc.start_post_failed", { communityId, err: String(err) });
  }
}

/** Joins a live challenge for one side (F5.5.01 to 06, 11). One side per wallet, ever. */
export async function joinChallenge(
  env: Env,
  wallet: string,
  row: ChallengeRow,
  sides: SideRow[],
  body: JoinChallengeBody,
  now: number = nowSecs(),
): Promise<{ side: string }> {
  if (row.status !== "live" || now >= row.ends_at)
    throw new ApiException("conflict", "This challenge is not taking players");
  if (row.kind === "new_members")
    throw new ApiException("conflict", "New members are counted automatically");
  const open = sides.filter((s) => s.invite === "accepted");
  let chosen: SideRow | undefined;
  if (row.kind === "camp") {
    if (!body.camp) throw new ApiException("bad_request", "Pick a camp: SOL or BTC");
    chosen = open.find((s) => s.camp === body.camp);
  } else if (row.kind === "versus") {
    const mine: SideRow[] = [];
    for (const s of open)
      if ((await communityAccess(env, s.community_id, wallet)).role) mine.push(s);
    chosen = mine.length > 1 ? mine.find((s) => s.community_id === body.community) : mine[0];
    if (!chosen)
      throw new ApiException("forbidden", "Only members of the two communities can join");
  } else chosen = open[0];
  if (!chosen) throw NOT_FOUND();
  const access = await communityAccess(env, chosen.community_id, wallet);
  if (!access.exists || access.archived || !access.role)
    throw new ApiException("forbidden", "Join the community first");
  // Rules of the community's talk apply to joining too: sanctions, guidelines, new-account limit.
  assertAllowed(
    await canPostIn(env, wallet, { kind: "community", id: chosen.community_id }, "post"),
  );

  const existing = await env.DB.prepare(
    "SELECT side FROM cc_participants WHERE challenge = ?1 AND wallet = ?2",
  )
    .bind(row.id, wallet)
    .first<{ side: string }>();
  if (existing) {
    if (existing.side !== chosen.side)
      throw new ApiException("conflict", "You already picked a side. It can't be changed");
    return { side: existing.side };
  }
  const res = await env.DB.prepare(
    `INSERT INTO cc_participants (challenge, wallet, side, joined_at)
     SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM cc_participants WHERE challenge = ?1) < ${PARTICIPANTS_MAX}
     ON CONFLICT (challenge, wallet) DO NOTHING`,
  )
    .bind(row.id, wallet, chosen.side, now)
    .run();
  if (!res.meta.changes) {
    const again = await env.DB.prepare(
      "SELECT side FROM cc_participants WHERE challenge = ?1 AND wallet = ?2",
    )
      .bind(row.id, wallet)
      .first<{ side: string }>();
    if (again?.side === chosen.side) return { side: again.side };
    if (again) throw new ApiException("conflict", "You already picked a side. It can't be changed");
    throw new ApiException("conflict", "This challenge is full");
  }
  return { side: chosen.side };
}

/** The invited community's owner or admin answers (F5.5.08). */
export async function answerInvite(
  env: Env,
  wallet: string,
  row: ChallengeRow,
  sides: SideRow[],
  accept: boolean,
  now: number = nowSecs(),
  defer: Defer = noDefer,
): Promise<ChallengeStatus> {
  const side = sides.find((s) => s.side === "b");
  if (!side) throw NOT_FOUND();
  // A stranger gets the same 404 whatever state the invitation is in.
  if (!isAdminRole((await communityAccess(env, side.community_id, wallet)).role)) throw NOT_FOUND();
  if (row.status !== "invited" || side.invite !== "invited")
    throw new ApiException("conflict", "This invitation was already answered");
  if ((side.invite_expires_at ?? 0) <= now)
    throw new ApiException("conflict", "This invitation has expired");
  if (accept) {
    // Accepting starts the clock now when the planned start has passed, keeping the length.
    const [a, c] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE cc_sides SET invite = 'accepted', accepted_by = ?2, answered_at = ?3
          WHERE challenge = ?1 AND side = 'b' AND invite = 'invited' AND invite_expires_at > ?3`,
      ).bind(row.id, wallet, now),
      env.DB.prepare(
        `UPDATE cc_challenges SET status = 'live', updated_at = ?2,
           starts_at = MAX(starts_at, ?2), ends_at = MAX(starts_at, ?2) + days * 86400
          WHERE id = ?1 AND status = 'invited'
            AND EXISTS (SELECT 1 FROM cc_sides WHERE challenge = ?1 AND side = 'b' AND invite = 'accepted')`,
      ).bind(row.id, now),
    ]);
    if (!a?.meta.changes || !c?.meta.changes)
      throw new ApiException("conflict", "This invitation was already answered");
    for (const s of sides) defer(announceStart(env, s.community_id, row.title, row.days));
    return "live";
  }
  const [a] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE cc_sides SET invite = 'declined', answered_at = ?2
        WHERE challenge = ?1 AND side = 'b' AND invite = 'invited'`,
    ).bind(row.id, now),
    env.DB.prepare(
      `UPDATE cc_challenges SET status = 'cancelled', updated_at = ?2
        WHERE id = ?1 AND status = 'invited'`,
    ).bind(row.id, now),
  ]);
  if (!a?.meta.changes) throw new ApiException("conflict", "This invitation was already answered");
  return "cancelled";
}

/** The host's owner or admin calls it off while it is still an invitation or running. */
export async function cancelChallenge(
  env: Env,
  wallet: string,
  row: ChallengeRow,
  now: number = nowSecs(),
): Promise<void> {
  if (!isAdminRole((await communityAccess(env, row.host_community, wallet)).role))
    throw NOT_FOUND();
  const res = await env.DB.prepare(
    `UPDATE cc_challenges SET status = 'cancelled', updated_at = ?2
      WHERE id = ?1 AND status IN ('invited', 'live')`,
  )
    .bind(row.id, now)
    .run();
  if (!res.meta.changes) throw new ApiException("conflict", "This challenge has already ended");
}
