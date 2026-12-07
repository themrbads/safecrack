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
  addHistory,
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
}

const COLS = `id, a_team, b_team, rounds, starts_at, status, a_milli, b_milli, rounds_done,
  created_by, created_at, updated_at, decided_at, finished_at`;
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
  if (!isAdminWallet(env, actor) && !(await canInteract(env, actor, b.captain, "invite")).ok) {
    notAvailable();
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
  const id = newId();
  // The pending caps and the decline pause are part of the INSERT, so a double submit can't pass.
  const r = await env.DB.prepare(
    `INSERT INTO team_matches (id, a_team, b_team, rounds, starts_at, status, created_by, created_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?5, 'proposed', ?6, ?7, ?7
      WHERE (SELECT COUNT(*) FROM team_matches WHERE (a_team = ?2 OR b_team = ?2) AND status IN ${PENDING}) < ?8
        AND (SELECT COUNT(*) FROM team_matches WHERE (a_team = ?3 OR b_team = ?3) AND status IN ${PENDING}) < ?8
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
    )
    .run();
  if (!r.meta.changes) {
    throw new ApiException("conflict", "Too many open matches, or that team said no recently.", {
      problem: "pending",
    });
  }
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
    "SELECT round FROM team_rounds_done WHERE lock_ts >= ?1 ORDER BY lock_ts LIMIT ?2",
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
export async function matchesTick(env: Env, ctx: Ctx, now: number, maxLive = 2): Promise<number> {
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
    await advance(env, ctx, m, now);
    n++;
  }
  return n;
}

async function advance(env: Env, ctx: Ctx, m: MatchRow, now: number) {
  const p = await progressOf(env, m);
  const complete = p.roundsDone >= m.rounds;
  const stale = !complete && now > m.starts_at + TEAM_LIMITS.matchLiveMaxSecs;
  const status: MatchStatus = complete ? "final" : stale ? "cancelled" : "live";
  const r = await env.DB.prepare(
    `UPDATE team_matches SET a_milli = ?2, b_milli = ?3, rounds_done = ?4, status = ?5, updated_at = ?6,
       finished_at = CASE WHEN ?5 = 'live' THEN NULL ELSE ?6 END
      WHERE id = ?1 AND status = 'live'`,
  )
    .bind(m.id, p.aMilli, p.bMilli, p.roundsDone, status, now)
    .run();
  if (!r.meta.changes || status !== "final") return;
  await finish(env, ctx, { ...m, a_milli: p.aMilli, b_milli: p.bMilli }, now);
}

const pts = (milli: number) => (milli / 1000).toFixed(1);

async function finish(env: Env, ctx: Ctx, m: MatchRow, now: number) {
  const [a, b] = await Promise.all([teamById(env, m.a_team), teamById(env, m.b_team)]);
  if (!a || !b) return;
  const w = matchWinner(m.a_milli, m.b_milli);
  const score = `${pts(m.a_milli)} to ${pts(m.b_milli)}`;
  const line = (t: TeamRow, o: TeamRow, mine: "a" | "b") =>
    w === "draw"
      ? `Drew with ${o.name}, ${score}`
      : w === mine
        ? `Beat ${o.name}, ${score}`
        : `Lost to ${o.name}, ${score}`;
  await Promise.all([
    addHistory(env, a.id, "match", line(a, b, "a"), now, `match:${m.id}`),
    addHistory(env, b.id, "match", line(b, a, "b"), now, `match:${m.id}`),
  ]);
  for (const t of [a, b]) {
    const o = t.id === a.id ? b : a;
    ctx.waitUntil(
      postSystemMessage(
        env,
        roomIdFor("team", t.id),
        w === "draw"
          ? `Match over: a draw with ${o.name}, ${score}.`
          : `Match over: ${(w === "a" ? a : b).name} won, ${score}.`,
        { pinned: true },
      ).catch(() => {}),
    );
  }
  if (w !== "draw") {
    const winner = w === "a" ? a : b;
    if (isPublicLive(winner)) {
      ctx.waitUntil(announce(env, winner, m, now));
    }
  }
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
