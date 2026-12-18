// Owned by workstream: teams. Team versus team: a captain proposes N rounds from a start time,
// the other captain accepts, and the job adds up both teams' round scores (read from
// team_round_scores, which scoreTeam() wrote) until N rounds after the start are done.
// Score = sum of round scores in thousandths, so a draw is a real draw. Nobody is paid.
import {
  matchWinner,
  type MatchStatus,
  milli,
  TEAM_LIMITS,
  type TeamMatchView,
} from "@safecrack/shared/teams";
import { type CronBudget, isSubrequestLimit } from "../lib/cron-budget";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import {
  canInteract,
  getProfileCards,
  notify,
  postSystemMessage,
  recordActivity,
  roomIdFor,
} from "./deps";
import { activeRoster } from "./members";
import {
  historyStatement,
  isAdminWallet,
  isPublicLive,
  notAvailable,
  type TeamRow,
  teamById,
  teamBySlug,
  toSummary,
} from "./store";

type Ctx = Pick<ExecutionContext, "waitUntil">;

export interface MatchRow {
  id: string;
  a_team: string;
  b_team: string;
  rounds: 5 | 10;
  starts_at: number;
  status: MatchStatus;
  a_milli: number;
  b_milli: number;
  rounds_done: number;
  created_by: string;
  created_at: number;
  updated_at: number;
  decided_at: number | null;
  finished_at: number | null;
  a_notified_at: number | null;
  b_notified_at: number | null;
}

const COLS = `id, a_team, b_team, rounds, starts_at, status, a_milli, b_milli, rounds_done,
  created_by, created_at, updated_at, decided_at, finished_at, a_notified_at, b_notified_at`;
const PENDING = "('proposed', 'accepted', 'live')";

const newId = () =>
  [...crypto.getRandomValues(new Uint8Array(10))]
    .map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36])
    .join("");

export const matchById = (env: Pick<Env, "DB">, id: string) =>
  env.DB.prepare(`SELECT ${COLS} FROM team_matches WHERE id = ?1`).bind(id).first<MatchRow>();

export async function matchesOf(env: Pick<Env, "DB">, teamId: string, limit = 30) {
  const r = await env.DB.prepare(
    `SELECT ${COLS} FROM team_matches WHERE a_team = ?1 OR b_team = ?1
     ORDER BY starts_at DESC LIMIT ?2`,
  )
    .bind(teamId, limit)
    .all<MatchRow>();
  return r.results;
}

// ---------- propose and answer ----------

const pendingFull = () =>
  new ApiException("conflict", "Too many open matches, or that team said no recently.", {
    problem: "pending",
  });

export async function proposeMatch(
  env: Env,
  ctx: Ctx,
  a: TeamRow,
  actor: string,
  body: { opponent: string; rounds: 5 | 10; startsAt: number },
  now: number,
): Promise<MatchRow> {
  const b = await teamBySlug(env, body.opponent);
  if (!b || b.id === a.id || !isPublicLive(b) || a.status !== "active" || a.removed_at !== null) {
    notAvailable();
  }
  if (
    body.startsAt < now + TEAM_LIMITS.matchStartMinSecs ||
    body.startsAt > now + TEAM_LIMITS.matchStartMaxSecs
  ) {
    throw new ApiException("bad_request", "Pick a start between 15 minutes and 7 days from now.", {
      field: "startsAt",
    });
  }
  for (const t of [a, b]) {
    if ((await activeRoster(env, t.id)).length < TEAM_LIMITS.minRanked) {
      throw new ApiException(
        "forbidden",
        `A team needs ${TEAM_LIMITS.minRanked} players to play a match.`,
        {
          problem: "small_team",
        },
      );
    }
  }
  // A blocked captain gets the ordinary "too many open matches" answer, so nobody learns of a block.
  if (!isAdminWallet(env, actor) && !(await canInteract(env, actor, b.captain, "invite")).ok) {
    throw pendingFull();
  }
  const id = newId();
  // The pending caps and the decline pause are part of the INSERT, so a double submit can't pass.
  const r = await env.DB.prepare(
    `INSERT INTO team_matches (id, a_team, b_team, rounds, starts_at, status, created_by, created_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?5, 'proposed', ?6, ?7, ?7
      WHERE (SELECT COUNT(*) FROM team_matches WHERE (a_team = ?2 OR b_team = ?2) AND status IN ${PENDING}) < ?8
        AND (SELECT COUNT(*) FROM team_matches WHERE b_team = ?3 AND status = 'proposed') < ?10
        AND NOT EXISTS (SELECT 1 FROM team_matches WHERE status IN ${PENDING}
              AND ((a_team = ?2 AND b_team = ?3) OR (a_team = ?3 AND b_team = ?2)))
        AND NOT EXISTS (SELECT 1 FROM team_matches WHERE status = 'declined' AND decided_at > ?9
              AND ((a_team = ?2 AND b_team = ?3) OR (a_team = ?3 AND b_team = ?2)))`,
  )
    .bind(
      id,
      a.id,
      b.id,
      body.rounds,
      body.startsAt,
      actor,
      now,
      TEAM_LIMITS.pendingMatchesMax,
      now - TEAM_LIMITS.redeclineSecs,
      TEAM_LIMITS.incomingMatchesMax,
    )
    .run();
  if (!r.meta.changes) throw pendingFull();
  ctx.waitUntil(
    notify(env, {
      kind: "challenge_invite",
      to: b.captain,
      actor,
      ref: { type: "team_match", id },
      dedupeKey: `team-match:${id}:challenge`,
      data: {
        text: `${a.name} wants to play ${body.rounds} rounds against ${b.name}`,
        url: `/team/${b.slug}/matches`,
      },
    }).catch(() => {}),
  );
  return (await matchById(env, id)) as MatchRow;
}

export async function answerMatch(
  env: Env,
  ctx: Ctx,
  m: MatchRow,
  captain: string,
  accept: boolean,
  now: number,
): Promise<MatchRow> {
  const [a, b] = await Promise.all([teamById(env, m.a_team), teamById(env, m.b_team)]);
  if (!a || !b || b.captain !== captain || m.status !== "proposed") notAvailable();
  if (accept) {
    if (m.starts_at <= now) {
      throw new ApiException("conflict", "That start time has passed. Ask for a new match.", {
        problem: "expired",
      });
    }
    for (const t of [a, b]) {
      if (t.status !== "active" || (await activeRoster(env, t.id)).length < TEAM_LIMITS.minRanked) {
        throw new ApiException(
          "forbidden",
          `A team needs ${TEAM_LIMITS.minRanked} players to play a match.`,
          {
            problem: "small_team",
          },
        );
      }
    }
  }
  const r = await env.DB.prepare(
    `UPDATE team_matches SET status = ?2, decided_at = ?3, updated_at = ?3
      WHERE id = ?1 AND status = 'proposed'`,
  )
    .bind(m.id, accept ? "accepted" : "declined", now)
    .run();
  if (!r.meta.changes) throw new ApiException("conflict", "That match was already answered.");
  if (accept) {
    for (const t of [a, b]) {
      const other = t.id === a.id ? b : a;
      ctx.waitUntil(
        postSystemMessage(
          env,
          roomIdFor("team", t.id),
          `Match on: ${m.rounds} rounds against ${other.name}, starting soon.`,
        ).catch(() => {}),
      );
    }
  }
  return (await matchById(env, m.id)) as MatchRow;
}

// ---------- scoring a match ----------

export interface Progress {
  roundsDone: number;
  aMilli: number;
  bMilli: number;
  perRound: { n: number; a: number; b: number }[];
}

/** Rounds scored since the match start (at most N), and each team's score in them. 2 D1 calls. */
export async function progressOf(env: Pick<Env, "DB">, m: MatchRow): Promise<Progress> {
  const rounds = await env.DB.prepare(
    "SELECT round FROM team_rounds_done WHERE lock_ts >= ?1 AND counted = 1 ORDER BY lock_ts LIMIT ?2",
  )
    .bind(m.starts_at, m.rounds)
    .all<{ round: string }>();
  const list = rounds.results.map((r) => r.round);
  const out: Progress = { roundsDone: list.length, aMilli: 0, bMilli: 0, perRound: [] };
  if (!list.length) return out;
  const marks = list.map((_, i) => `?${i + 3}`).join(",");
  const scores = await env.DB.prepare(
    `SELECT team_id, round, sum_top, k FROM team_round_scores
      WHERE team_id IN (?1, ?2) AND round IN (${marks})`,
  )
    .bind(m.a_team, m.b_team, ...list)
    .all<{ team_id: string; round: string; sum_top: number; k: number }>();
  const at = new Map(scores.results.map((s) => [`${s.team_id}|${s.round}`, milli(s.sum_top, s.k)]));
  list.forEach((round, i) => {
    const a = at.get(`${m.a_team}|${round}`) ?? 0;
    const b = at.get(`${m.b_team}|${round}`) ?? 0;
    out.aMilli += a;
    out.bMilli += b;
    out.perRound.push({ n: i + 1, a: a / 1000, b: b / 1000 });
  });
  return out;
}

/**
 * One cron pass: expire unanswered proposals, start accepted matches, add up live ones and close
 * the finished. Each step is its own statement and safe to repeat, so a tick that is cut off just
 * carries on at the next one. `maxLive` bounds the work (3 D1 calls per match).
 */
export async function matchesTick(
  env: Env,
  now: number,
  maxLive = 2,
  budget?: CronBudget,
): Promise<number> {
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE team_matches SET status = 'cancelled', updated_at = ?1
        WHERE status = 'proposed' AND (created_at < ?2 OR starts_at <= ?1)`,
    ).bind(now, now - TEAM_LIMITS.matchAnswerSecs),
    env.DB.prepare(
      `UPDATE team_matches SET status = 'live', updated_at = ?1 WHERE status = 'accepted' AND starts_at <= ?1`,
    ).bind(now),
  ]);
  const live = await env.DB.prepare(
    `SELECT ${COLS} FROM team_matches WHERE status = 'live' ORDER BY updated_at LIMIT ?1`,
  )
    .bind(maxLive)
    .all<MatchRow>();
  let n = 0;
  for (const m of live.results) {
    await advance(env, m, now);
    n++;
  }
  // Results of finished matches that still need their chat post: only with D1 calls to spare.
  if (!budget || budget.d1.remaining >= NOTIFY_CALLS + 4) {
    try {
      await notifyFinished(env, now);
    } catch (err) {
      if (isSubrequestLimit(err)) throw err;
      console.error("teams: result post failed, will retry", err);
    }
  }
  return n;
}

async function advance(env: Env, m: MatchRow, now: number) {
  const p = await progressOf(env, m);
  const complete = p.roundsDone >= m.rounds;
  const stale = !complete && now > m.starts_at + TEAM_LIMITS.matchLiveMaxSecs;
  const status: MatchStatus = complete ? "final" : stale ? "cancelled" : "live";
  const update = env.DB.prepare(
    `UPDATE team_matches SET a_milli = ?2, b_milli = ?3, rounds_done = ?4, status = ?5, updated_at = ?6,
       finished_at = CASE WHEN ?5 = 'live' THEN NULL ELSE ?6 END
      WHERE id = ?1 AND status = 'live'`,
  ).bind(m.id, p.aMilli, p.bMilli, p.roundsDone, status, now);
  if (status !== "final") {
    await update.run();
    return;
  }
  // The result and both history rows go in ONE batch: a tick cut off before it leaves the match
  // live (the next tick redoes it), and one that got through leaves nothing missing. The chat
  // post and the win announcement come later (notifyFinished) and can be retried.
  const [a, b] = await Promise.all([teamById(env, m.a_team), teamById(env, m.b_team)]);
  const writes = [update];
  if (a && b) {
    const done = { ...m, a_milli: p.aMilli, b_milli: p.bMilli };
    writes.push(
      historyStatement(env, a.id, "match", historyLine(done, a, b, "a"), now, `match:${m.id}`),
      historyStatement(env, b.id, "match", historyLine(done, b, a, "b"), now, `match:${m.id}`),
    );
  }
  await env.DB.batch(writes);
}

const pts = (milli: number) => (milli / 1000).toFixed(1);
const scoreText = (m: MatchRow) => `${pts(m.a_milli)} to ${pts(m.b_milli)}`;

function historyLine(m: MatchRow, t: TeamRow, o: TeamRow, mine: "a" | "b"): string {
  const w = matchWinner(m.a_milli, m.b_milli);
  const score = scoreText(m);
  return w === "draw"
    ? `Drew with ${o.name}, ${score}`
    : w === mine
      ? `Beat ${o.name}, ${score}`
      : `Lost to ${o.name}, ${score}`;
}

/** D1 calls notifyFinished may spend: 2 reads, then about 3 per team (post, pin, mark). */
export const NOTIFY_CALLS = 12;
const NOTIFY_GIVE_UP_SECS = 86_400;

/**
 * Posts the pinned result in each team's chat and announces a public win, for one finished match
 * at a time. Each team's step is marked done when it is through, so a budget cut or a failed post
 * is retried on the next tick (and the announcement has a dedupe key). A match that still fails
 * a day after it ended is marked done so it can't be retried forever.
 */
export async function notifyFinished(env: Env, now: number): Promise<number> {
  const m = await env.DB.prepare(
    `SELECT ${COLS} FROM team_matches
      WHERE status = 'final' AND (a_notified_at IS NULL OR b_notified_at IS NULL)
      ORDER BY finished_at LIMIT 1`,
  ).first<MatchRow>();
  if (!m) return 0;
  const [a, b] = await Promise.all([teamById(env, m.a_team), teamById(env, m.b_team)]);
  const w = matchWinner(m.a_milli, m.b_milli);
  const score = scoreText(m);
  const stale = now - (m.finished_at ?? now) > NOTIFY_GIVE_UP_SECS;
  for (const side of ["a", "b"] as const) {
    if ((side === "a" ? m.a_notified_at : m.b_notified_at) !== null) continue;
    const t = side === "a" ? a : b;
    const o = side === "a" ? b : a;
    try {
      if (t && o) {
        await postSystemMessage(
          env,
          roomIdFor("team", t.id),
          w === "draw"
            ? `Match over: a draw with ${o.name}, ${score}.`
            : `Match over: ${(w === "a" ? a : b)?.name} won, ${score}.`,
          { pinned: true },
        );
        if (w === side && isPublicLive(t)) await announce(env, t, m, m.finished_at ?? now);
      }
    } catch (err) {
      if (!stale) throw err;
    }
    await env.DB.prepare(
      `UPDATE team_matches SET ${side}_notified_at = ?2 WHERE id = ?1 AND ${side}_notified_at IS NULL`,
    )
      .bind(m.id, now)
      .run();
  }
  return 1;
}

/** A win goes to the captain's followers only if their profile and wallet are public. */
async function announce(env: Env, winner: TeamRow, m: MatchRow, now: number) {
  const cards = await getProfileCards(env, [winner.captain]);
  const card = cards.get(winner.captain);
  if (!card || card.wallet === null || card.private) return;
  await recordActivity(env, {
    actor: winner.captain,
    kind: "achievement",
    ref: { type: "team", id: winner.id },
    payload: { title: `${winner.name} won a team match`, url: `/team/${winner.slug}/matches` },
    dedupeKey: `team-match:${m.id}:won`,
    occurredAt: now,
  });
}

// ---------- views ----------

export function matchView(
  m: MatchRow,
  a: TeamRow,
  b: TeamRow,
  perRound: { n: number; a: number; b: number }[] = [],
): TeamMatchView {
  const over = m.status === "final";
  return {
    id: m.id,
    a: toSummary(a),
    b: toSummary(b),
    rounds: m.rounds,
    startsAt: m.starts_at,
    status: m.status,
    aScore: m.a_milli / 1000,
    bScore: m.b_milli / 1000,
    roundsDone: m.rounds_done,
    perRound,
    winner: over ? matchWinner(m.a_milli, m.b_milli) : null,
  };
}
