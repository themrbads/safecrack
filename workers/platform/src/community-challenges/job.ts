// Owned by workstream: spectator-events (ADR 0025). The challenge tracker: reads settled rounds
// from the indexer's read model and adds each participant's calls to their tally. Every step is
// safe to run twice: a page of rounds is applied in ONE D1 batch whose updates only match while
// the challenge cursor still holds the value the page was read at, so a cut-off or overlapping
// tick can never count a round twice.
import { LEG_OFF } from "@safecrack/shared";
import {
  CHALLENGE_PRESETS,
  type SideInput,
  scoreChallenge,
  type Tally,
  ticketTally,
} from "@safecrack/shared/community-challenges";
import type { FEED_ASSETS } from "@safecrack/shared/stats";
import { parseLegs } from "../insights/crowd";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { announce, communityById } from "./deps";
import { CHALLENGE_COLS, type ChallengeRow, GRACE_SECS, nowSecs, sidesOf } from "./store";

/** Rounds applied per tick. A round with many tickets stays inside the D1 row budget. */
export const ROUNDS_PER_TICK = 10;
/** A round counts this long after it settled, so a late indexer write is not skipped. */
export const SETTLE_LAG_SECS = 60;

type Camp = (typeof FEED_ASSETS)[number];

/** Invitations nobody answered in time expire, and their challenge is cancelled. One D1 call. */
export async function expireInvites(env: Pick<Env, "DB">, now: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE cc_challenges SET status = 'cancelled', updated_at = ?1
        WHERE status = 'invited' AND EXISTS (
          SELECT 1 FROM cc_sides s WHERE s.challenge = cc_challenges.id
            AND s.invite = 'invited' AND s.invite_expires_at <= ?1)`,
    ).bind(now),
    env.DB.prepare(
      `UPDATE cc_sides SET invite = 'expired', answered_at = ?1
        WHERE invite = 'invited' AND invite_expires_at <= ?1`,
    ).bind(now),
  ]);
}

const parseCursor = (cursor: string, floor: number): [number, string] => {
  const [t, a] = cursor.split(":");
  const closed = Number(t);
  return Number.isFinite(closed) && closed > floor ? [closed, a ?? ""] : [floor, ""];
};

interface RoundRow {
  address: string;
  pool: string;
  closed_at: number;
  result_mask: number;
}
interface TicketRow {
  round: string;
  wallet: string;
  side: string;
  picks: number;
  cur: number;
}

/**
 * Adds one page of settled rounds to a ranked challenge, recomputes the standings when anything
 * changed, and finalizes once the window and its grace hour are over. Returns the work done:
 * the number of rounds applied.
 */
export async function trackChallenge(env: Env, row: ChallengeRow, now: number): Promise<number> {
  const preset = CHALLENGE_PRESETS[row.kind];
  const sides = await sidesOf(env, row.id);
  const camps = new Map(sides.map((s) => [s.side, (s.camp as Camp | null) ?? null]));
  const [cl, ca] = parseCursor(row.cursor, row.starts_at);

  const { results: rounds } = await env.DB.prepare(
    `SELECT address, pool, closed_at, result_mask FROM rounds
      WHERE state = 1 AND has_result = 1 AND result_mask IS NOT NULL
        AND (closed_at > ?1 OR (closed_at = ?1 AND address > ?2))
        AND closed_at <= ?3 AND lock_ts >= ?4 AND lock_ts < ?5
      ORDER BY closed_at, address LIMIT ${ROUNDS_PER_TICK}`,
  )
    .bind(cl, ca, now - SETTLE_LAG_SECS, row.starts_at, row.ends_at)
    .all<RoundRow>();

  const stmts: D1PreparedStatement[] = [];
  if (rounds.length) {
    const poolIds = [...new Set(rounds.map((r) => r.pool))];
    const roundIds = rounds.map((r) => r.address);
    const [poolsRes, ticketsRes] = await env.DB.batch([
      env.DB.prepare(
        `SELECT address, legs FROM pools WHERE address IN (${poolIds.map(() => "?").join(",")})`,
      ).bind(...poolIds),
      env.DB.prepare(
        `SELECT t.round AS round, t.owner AS wallet, p.side AS side, t.picks AS picks, p.rounds AS cur
           FROM tickets t JOIN cc_participants p ON p.challenge = ?1 AND p.wallet = t.owner
          WHERE t.round IN (${roundIds.map(() => "?").join(",")})
            AND t.picks IS NOT NULL AND t.entry_at >= p.joined_at
          ORDER BY t.round, t.entry_at, t.address`,
      ).bind(row.id, ...roundIds),
    ]);
    const legsOf = new Map(
      ((poolsRes?.results ?? []) as { address: string; legs: string }[]).map((p) => [
        p.address,
        parseLegs(p.legs),
      ]),
    );
    const byRound = new Map(rounds.map((r) => [r.address, r]));
    const add = new Map<string, { rounds: number; correct: number; calls: number }>();
    const cur = new Map<string, number>();
    const seen = new Set<string>();
    for (const t of (ticketsRes?.results ?? []) as TicketRow[]) {
      const key = `${t.round}:${t.wallet}`;
      if (seen.has(key)) continue; // only the first ticket in each vault counts
      seen.add(key);
      const r = byRound.get(t.round);
      const legs = legsOf.get(r?.pool ?? "");
      if (!r || !legs) continue;
      cur.set(t.wallet, cur.get(t.wallet) ?? t.cur);
      const have = (cur.get(t.wallet) ?? 0) + (add.get(t.wallet)?.rounds ?? 0);
      if (preset.maxRounds !== null && have >= preset.maxRounds) continue;
      const offMask = legs.reduce((m, l, i) => (l.kind === LEG_OFF ? m | (1 << i) : m), 0);
      const tally = ticketTally(t.picks, r.result_mask, legs, offMask, camps.get(t.side) ?? null);
      const sum = add.get(t.wallet) ?? { rounds: 0, correct: 0, calls: 0 };
      if (tally.calls === 0) continue;
      add.set(t.wallet, {
        rounds: sum.rounds + 1,
        correct: sum.correct + tally.correct,
        calls: sum.calls + tally.calls,
      });
    }
    const last = rounds[rounds.length - 1] as RoundRow;
    const next = `${last.closed_at}:${last.address}`;
    if (add.size) {
      // One statement for the whole page. It only matches while the cursor is where we read it.
      stmts.push(
        env.DB.prepare(
          `UPDATE cc_participants
              SET rounds = rounds + j.r, correct = correct + j.c, calls = calls + j.n
             FROM (SELECT json_extract(value, '$.w') AS w, json_extract(value, '$.r') AS r,
                          json_extract(value, '$.c') AS c, json_extract(value, '$.n') AS n
                     FROM json_each(?2)) AS j
            WHERE cc_participants.challenge = ?1 AND cc_participants.wallet = j.w
              AND (SELECT cursor FROM cc_challenges WHERE id = ?1) = ?3`,
        ).bind(
          row.id,
          JSON.stringify([...add].map(([w, v]) => ({ w, r: v.rounds, c: v.correct, n: v.calls }))),
          row.cursor,
        ),
      );
    }
    stmts.push(
      env.DB.prepare(
        "UPDATE cc_challenges SET cursor = ?3, tracked_at = ?4 WHERE id = ?1 AND cursor = ?2",
      ).bind(row.id, row.cursor, next, now),
    );
    await env.DB.batch(stmts);
    row = { ...row, cursor: next };
  } else {
    await env.DB.prepare("UPDATE cc_challenges SET tracked_at = ?2 WHERE id = ?1")
      .bind(row.id, now)
      .run();
  }

  const caughtUp = rounds.length < ROUNDS_PER_TICK;
  const over = now >= row.ends_at + GRACE_SECS;
  if (rounds.length || (over && caughtUp))
    await writeStandings(
      env,
      row,
      sides.map((s) => s.side),
      now,
      over && caughtUp,
    );
  return rounds.length;
}

/** Standings from the stored tallies: the top 10 and the qualifying count of each side. */
async function writeStandings(
  env: Env,
  row: ChallengeRow,
  sideIds: string[],
  now: number,
  finalize: boolean,
): Promise<void> {
  const preset = CHALLENGE_PRESETS[row.kind];
  const reads = await env.DB.batch(
    sideIds.flatMap((side) => [
      env.DB.prepare(
        `SELECT wallet AS key, rounds, correct, calls FROM cc_participants
          WHERE challenge = ?1 AND side = ?2 AND rounds >= ?3 AND calls > 0
          ORDER BY correct * 1.0 / calls DESC, rounds DESC, wallet LIMIT 10`,
      ).bind(row.id, side, preset.minRounds),
      env.DB.prepare(
        `SELECT COUNT(*) AS joined, COALESCE(SUM(rounds >= ?3 AND calls > 0), 0) AS qualifying
           FROM cc_participants WHERE challenge = ?1 AND side = ?2`,
      ).bind(row.id, side, preset.minRounds),
    ]),
  );
  const inputs: SideInput[] = sideIds.map((side, i) => {
    const counts = ((reads[i * 2 + 1]?.results ?? [])[0] ?? {}) as {
      joined?: number;
      qualifying?: number;
    };
    return {
      side,
      tallies: (reads[i * 2]?.results ?? []) as unknown as Tally[],
      joined: counts.joined ?? 0,
      qualifying: counts.qualifying ?? 0,
    };
  });
  const result = scoreChallenge(preset, inputs);
  const writes = result.sides.map((s) =>
    env.DB.prepare(
      `INSERT INTO cc_standings (challenge, side, score, joined, qualifying, ranked, rank, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
       ON CONFLICT (challenge, side) DO UPDATE SET score = ?3, joined = ?4, qualifying = ?5,
         ranked = ?6, rank = ?7, updated_at = ?8`,
    ).bind(row.id, s.side, s.score, s.joined, s.qualifying, s.ranked ? 1 : 0, s.rank, now),
  );
  if (finalize) {
    // Two-sided kinds crown a side; a ladder crowns nobody (its players are ranked on the page).
    const winner = preset.sides === 2 ? result.winner : null;
    writes.push(
      env.DB.prepare(
        `UPDATE cc_challenges SET status = 'final', winner = ?2, tie = ?3, finalized_at = ?4, updated_at = ?4
          WHERE id = ?1 AND status = 'live'`,
      ).bind(row.id, winner, preset.sides === 2 && result.tie ? 1 : 0, now),
    );
  }
  await env.DB.batch(writes);
}

/** "New members who played": a count, no tallies. Two D1 calls. */
export async function trackNewMembers(env: Env, row: ChallengeRow, now: number): Promise<void> {
  const upTo = Math.min(now, row.ends_at);
  const res = await env.DB.prepare(
    `SELECT COUNT(DISTINCT m.wallet) AS n FROM community_members m
       JOIN tickets t ON t.owner = m.wallet
      WHERE m.community_id = ?1 AND m.status = 'active' AND m.joined_at >= ?2 AND m.joined_at < ?3
        AND t.entry_at >= m.joined_at AND t.entry_at < ?3 AND t.picks IS NOT NULL`,
  )
    .bind(row.host_community, row.starts_at, row.ends_at)
    .first<{ n: number }>();
  const n = res?.n ?? 0;
  const over = now >= row.ends_at + GRACE_SECS;
  const writes = [
    env.DB.prepare(
      `INSERT INTO cc_standings (challenge, side, score, joined, qualifying, ranked, rank, updated_at)
       VALUES (?1, 'a', ?2, ?2, ?2, 1, 1, ?3)
       ON CONFLICT (challenge, side) DO UPDATE SET score = ?2, joined = ?2, qualifying = ?2, updated_at = ?3`,
    ).bind(row.id, n, now),
    env.DB.prepare("UPDATE cc_challenges SET tracked_at = ?2 WHERE id = ?1").bind(row.id, upTo),
  ];
  if (over)
    writes.push(
      env.DB.prepare(
        `UPDATE cc_challenges SET status = 'final', finalized_at = ?2, updated_at = ?2
          WHERE id = ?1 AND status = 'live'`,
      ).bind(row.id, now),
    );
  await env.DB.batch(writes);
}

/**
 * Posts the final result in each side's community, once. The announced flag is claimed first
 * (a compare-and-set), so a repeated or overlapping tick posts nothing a second time.
 */
export async function announceResult(env: Env, now: number): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT ${CHALLENGE_COLS} FROM cc_challenges WHERE status = 'final' AND announced_at IS NULL
      ORDER BY finalized_at LIMIT 1`,
  ).first<ChallengeRow>();
  if (!row) return false;
  const claimed = await env.DB.prepare(
    "UPDATE cc_challenges SET announced_at = ?2 WHERE id = ?1 AND announced_at IS NULL",
  )
    .bind(row.id, now)
    .run();
  if (!claimed.meta.changes) return false;
  const sides = await sidesOf(env, row.id);
  const { results: st } = await env.DB.prepare(
    "SELECT side, score, rank FROM cc_standings WHERE challenge = ?1",
  )
    .bind(row.id)
    .all<{ side: string; score: number | null; rank: number | null }>();
  const scoreOf = (side: string) => st.find((s) => s.side === side)?.score ?? null;
  const pct = (v: number | null) =>
    v === null ? "not enough players" : `${Math.round(v * 1000) / 10}%`;
  const done = sides.filter((s) => s.invite === "accepted");
  const names = new Map<string, string>();
  for (const s of done)
    names.set(s.side, (await communityById(env, s.community_id))?.name ?? "A community");
  let text: string;
  if (row.kind === "new_members")
    text = `${row.title} is over. ${Math.round(scoreOf("a") ?? 0)} new members played.`;
  else if (done.length === 2) {
    const label = (s: (typeof done)[number]) =>
      row.kind === "camp" ? `${s.camp} camp` : (names.get(s.side) ?? "Side");
    const a = done[0];
    const b = done[1];
    if (!a || !b) return true;
    const head = row.winner
      ? `${label(done.find((s) => s.side === row.winner) ?? a)} won ${row.title}.`
      : row.tie
        ? `${row.title} ended in a tie.`
        : `${row.title} is over. Not enough players to rank a side.`;
    text = `${head} ${label(a)} ${pct(scoreOf(a.side))}, ${label(b)} ${pct(scoreOf(b.side))}.`;
  } else text = `${row.title} is over. Open the challenge page to see the final standings.`;
  // A camp challenge has both sides in one community: one post, not two.
  for (const id of new Set(done.map((s) => s.community_id))) {
    try {
      const c = await communityById(env, id);
      if (c) await announce(env, c, row.created_by, text, now);
    } catch (err) {
      log("warn", "cc.result_post_failed", { id: row.id, community: id, err: String(err) });
    }
  }
  return true;
}

/** One cron tick: expire invitations, then announce a result, else track the stalest challenge. */
export async function runChallengesTick(env: Env, now = nowSecs()): Promise<void> {
  await expireInvites(env, now);
  if (await announceResult(env, now)) return;
  const row = await env.DB.prepare(
    `SELECT ${CHALLENGE_COLS} FROM cc_challenges WHERE status = 'live' AND starts_at <= ?1
      ORDER BY tracked_at LIMIT 1`,
  )
    .bind(now)
    .first<ChallengeRow>();
  if (!row) return;
  if (row.kind === "new_members") await trackNewMembers(env, row, now);
  else await trackChallenge(env, row, now);
}
