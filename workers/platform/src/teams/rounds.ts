// Owned by workstream: teams. Scores settled rounds for every team (ADR 0033) and rolls them up.
// Everything is read from the indexer's `tickets` and `rounds` tables with scoreTeam() (pure), so
// the numbers can be rebuilt from chain. A round is written in one D1 batch together with its
// `team_rounds_done` row: a tick cut off half way leaves nothing behind and the next tick redoes
// the whole round; running a round twice fails on the primary key and adds nothing.
import { LEGS } from "@safecrack/shared/domain";
import {
  type RoundTicket,
  rankScore,
  scoreTeam,
  TEAM_LIMITS,
  type TeamStatsView,
} from "@safecrack/shared/teams";
import type { Env } from "../lib/env";
import { CRYPTO_POOL } from "../lib/game/deployment";
import { MIN_VAULT_OWNERS, MIN_VAULT_TICKETS } from "../leaderboards/ranking";

export const DAY = 86_400;
const IN_CHUNK = 80;

interface TicketRow {
  team_id: string;
  wallet: string;
  picks: number;
  poster: string | null;
  slot: number | null;
}

/**
 * Score up to `max` settled rounds of the main pool that no team has scored yet, oldest first.
 * About 4 D1 calls a round. Returns how many it finished.
 */
export async function scoreNextRounds(
  env: Env,
  now: number,
  max = 2,
  mainPool: string = CRYPTO_POOL,
): Promise<number> {
  const rounds = await env.DB.prepare(
    `SELECT r.address AS addr, r.lock_ts AS lock_ts, r.result_mask AS mask
       FROM rounds r
      WHERE r.pool = ?2 AND r.state = 1 AND r.has_result = 1 AND r.result_mask IS NOT NULL AND r.lock_ts IS NOT NULL
        AND r.lock_ts >= COALESCE((SELECT MIN(created_at) FROM team_teams), 9999999999)
        AND NOT EXISTS (SELECT 1 FROM team_rounds_done d WHERE d.round = r.address)
      ORDER BY r.lock_ts LIMIT ?1`,
  )
    .bind(max, mainPool)
    .all<{ addr: string; lock_ts: number; mask: number }>();
  let done = 0;
  for (const r of rounds.results) {
    if (await scoreRound(env, r.addr, r.lock_ts, r.mask, now, mainPool)) done++;
  }
  return done;
}

export async function scoreRound(
  env: Env,
  round: string,
  lockTs: number,
  mask: number,
  now: number,
  mainPool: string = CRYPTO_POOL,
): Promise<boolean> {
  // Same bar as the global boards (leaderboards/aggregate.ts): a vault with too few tickets or
  // wallets proves nothing, and only the main pool counts (not canary or special-mode pools).
  // A round that fails it is marked done without scores so it is never looked at again.
  const vault = await env.DB.prepare(
    `SELECT r.pool AS pool,
            (SELECT COUNT(*) FROM tickets x WHERE x.round = r.address) AS tickets,
            (SELECT COUNT(DISTINCT x.owner) FROM tickets x
              WHERE x.round = r.address AND x.owner IS NOT NULL) AS owners
       FROM rounds r WHERE r.address = ?1`,
  )
    .bind(round)
    .first<{ pool: string; tickets: number; owners: number }>();
  if (
    !vault ||
    vault.pool !== mainPool ||
    vault.tickets < MIN_VAULT_TICKETS ||
    vault.owners < MIN_VAULT_OWNERS
  ) {
    try {
      await env.DB.prepare(
        "INSERT INTO team_rounds_done (round, lock_ts, closed_at, processed_at, counted) VALUES (?1, ?2, ?2, ?3, 0)",
      )
        .bind(round, lockTs, now)
        .run();
    } catch (err) {
      if (String(err).includes("UNIQUE") || String(err).includes("PRIMARY")) return false;
      throw err;
    }
    return true;
  }
  // Tickets of team members who were on the team at the lock. A tail that the wash rules flagged
  // (board_flags, ADR 0011) counts for nothing here either.
  const tix = await env.DB.prepare(
    `SELECT m.team_id AS team_id, t.owner AS wallet, t.picks AS picks, t.poster AS poster,
            t.entry_slot AS slot
       FROM tickets t
       JOIN team_members m ON m.wallet = t.owner AND m.joined_at <= ?2
            AND (m.status = 'active' OR m.left_at > ?2)
       JOIN team_teams tt ON tt.id = m.team_id AND tt.status <> 'disbanded' AND tt.removed_at IS NULL
       LEFT JOIN board_flags f ON f.wallet = t.owner AND f.related = t.poster AND f.status <> 'cleared'
      WHERE t.round = ?1 AND t.picks IS NOT NULL AND t.owner IS NOT NULL AND f.id IS NULL`,
  )
    .bind(round, lockTs)
    .all<TicketRow>();
  const byTeam = new Map<string, RoundTicket[]>();
  for (const t of tix.results) {
    const list = byTeam.get(t.team_id) ?? [];
    list.push({ wallet: t.wallet, picks: t.picks, poster: t.poster, slot: t.slot ?? 0 });
    byTeam.set(t.team_id, list);
  }
  const teamIds = [...byTeam.keys()];
  const rosters = new Map<string, string[]>();
  for (let i = 0; i < teamIds.length; i += IN_CHUNK) {
    const ids = teamIds.slice(i, i + IN_CHUNK);
    const marks = ids.map((_, n) => `?${n + 2}`).join(",");
    const rows = await env.DB.prepare(
      `SELECT team_id, wallet FROM team_members WHERE joined_at <= ?1
         AND (status = 'active' OR left_at > ?1) AND team_id IN (${marks})`,
    )
      .bind(lockTs, ...ids)
      .all<{ team_id: string; wallet: string }>();
    for (const r of rows.results) {
      const list = rosters.get(r.team_id) ?? [];
      list.push(r.wallet);
      rosters.set(r.team_id, list);
    }
  }
  const day = Math.floor(lockTs / DAY) * DAY;
  const writes: D1PreparedStatement[] = [
    // First: a second run of this round fails here and the whole batch rolls back.
    env.DB.prepare(
      "INSERT INTO team_rounds_done (round, lock_ts, closed_at, processed_at) VALUES (?1, ?2, ?2, ?3)",
    ).bind(round, lockTs, now),
  ];
  for (const [teamId, tickets] of byTeam) {
    // A vault the team filled alone proves nothing: at least one wallet from outside the team.
    const inside = new Set(tickets.map((t) => t.wallet)).size;
    if (vault.owners - inside < 1) continue;
    const s = scoreTeam(rosters.get(teamId) ?? [], tickets, mask);
    if (s.played === 0) continue;
    writes.push(
      env.DB.prepare(
        `INSERT INTO team_round_scores (team_id, round, lock_ts, sum_top, k, played)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      ).bind(teamId, round, lockTs, s.sumTop, s.k, s.played),
    );
    // Only rounds in which 3 or more members played count towards accuracy and rank.
    if (s.ranked && s.played >= TEAM_LIMITS.minRanked) {
      writes.push(
        env.DB.prepare(
          `INSERT INTO team_daily (team_id, day, rounds, correct, total) VALUES (?1, ?2, 1, ?3, ?4)
           ON CONFLICT (team_id, day) DO UPDATE SET rounds = rounds + 1,
             correct = correct + excluded.correct, total = total + excluded.total`,
        ).bind(teamId, day, s.sumTop, s.k * LEGS),
        env.DB.prepare("UPDATE team_teams SET board_dirty_at = ?2 WHERE id = ?1").bind(teamId, now),
      );
      if (s.sumTop === s.k * LEGS) {
        writes.push(
          env.DB.prepare(
            `INSERT OR IGNORE INTO team_history (team_id, kind, text, ref, created_at)
             VALUES (?1, 'milestone', 'First perfect team round: every counted call was right', 'perfect-first', ?2)`,
          ).bind(teamId, now),
        );
      }
    }
  }
  try {
    await env.DB.batch(writes);
  } catch (err) {
    if (String(err).includes("UNIQUE") || String(err).includes("PRIMARY")) return false;
    throw err;
  }
  return true;
}

// ---------- rollup ----------

const CURSOR = "rollup";
export const ROLLUP_PAGE = 50;
export const MILESTONES = [
  { rounds: 10, ref: "rounds-10", text: "10 rounds played together" },
  { rounds: 50, ref: "rounds-50", text: "50 rounds played together" },
  { rounds: 200, ref: "rounds-200", text: "200 rounds played together" },
] as const;

interface DailyAgg {
  team_id: string;
  r_all: number;
  c_all: number;
  t_all: number;
  r7: number;
  c7: number;
  t7: number;
}

/**
 * One page of teams per call (cursor in team_cursor): the 7-day and all-time stats rows. Wraps to
 * the start when it reaches the end. 3 D1 calls.
 */
export async function rollupPage(env: Env, now: number): Promise<number> {
  const cur = await env.DB.prepare("SELECT value FROM team_cursor WHERE name = ?1")
    .bind(CURSOR)
    .first<{ value: string | null }>();
  const since = Math.floor(now / DAY) * DAY - 6 * DAY;
  const page = await env.DB.prepare(
    `SELECT team_id, SUM(rounds) AS r_all, SUM(correct) AS c_all, SUM(total) AS t_all,
            SUM(CASE WHEN day >= ?2 THEN rounds ELSE 0 END) AS r7,
            SUM(CASE WHEN day >= ?2 THEN correct ELSE 0 END) AS c7,
            SUM(CASE WHEN day >= ?2 THEN total ELSE 0 END) AS t7
       FROM team_daily WHERE team_id > ?1 GROUP BY team_id ORDER BY team_id LIMIT ?3`,
  )
    .bind(cur?.value ?? "", since, ROLLUP_PAGE)
    .all<DailyAgg>();
  const writes: D1PreparedStatement[] = [];
  for (const a of page.results) {
    for (const [win, rounds, correct, total] of [
      ["7d", a.r7, a.c7, a.t7],
      ["all", a.r_all, a.c_all, a.t_all],
    ] as const) {
      writes.push(
        env.DB.prepare(
          `INSERT INTO team_stats (team_id, win, rounds, correct, total, rank_score, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
           ON CONFLICT (team_id, win) DO UPDATE SET rounds = excluded.rounds, correct = excluded.correct,
             total = excluded.total, rank_score = excluded.rank_score, updated_at = excluded.updated_at`,
        ).bind(a.team_id, win, rounds, correct, total, rankScore(correct, total / LEGS), now),
      );
    }
    for (const m of MILESTONES) {
      if (a.r_all >= m.rounds) {
        writes.push(
          env.DB.prepare(
            `INSERT OR IGNORE INTO team_history (team_id, kind, text, ref, created_at)
             VALUES (?1, 'milestone', ?2, ?3, ?4)`,
          ).bind(a.team_id, m.text, m.ref, now),
        );
      }
    }
  }
  const last = page.results.at(-1)?.team_id;
  writes.push(
    env.DB.prepare(
      `INSERT INTO team_cursor (name, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(CURSOR, page.results.length < ROLLUP_PAGE ? null : (last ?? null), now),
  );
  await env.DB.batch(writes);
  return page.results.length;
}

// ---------- reading ----------

export interface StatRow {
  team_id: string;
  win: "7d" | "all";
  rounds: number;
  correct: number;
  total: number;
  rank_score: number;
}

export function statsView(row: StatRow | undefined, memberCount: number): TeamStatsView {
  if (!row || row.total === 0) {
    return { rounds: row?.rounds ?? 0, accuracy: null, rankScore: null, ranked: false };
  }
  return {
    rounds: row.rounds,
    accuracy: row.correct / row.total,
    rankScore: row.rank_score,
    ranked: row.rounds >= TEAM_LIMITS.roundsToRank && memberCount >= TEAM_LIMITS.minRanked,
  };
}

export async function statsFor(
  env: Pick<Env, "DB">,
  teamId: string,
): Promise<{ "7d"?: StatRow; all?: StatRow }> {
  const r = await env.DB.prepare(
    "SELECT team_id, win, rounds, correct, total, rank_score FROM team_stats WHERE team_id = ?1",
  )
    .bind(teamId)
    .all<StatRow>();
  return {
    "7d": r.results.find((x) => x.win === "7d"),
    all: r.results.find((x) => x.win === "all"),
  };
}

/** Rank of a team on a window among public ranked teams, or null while unranked. */
export async function rankOf(
  env: Pick<Env, "DB">,
  teamId: string,
  win: "7d" | "all",
): Promise<number | null> {
  const r = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM team_stats o JOIN team_teams ot ON ot.id = o.team_id
               WHERE o.win = ?2 AND o.rounds >= ?3 AND ot.status = 'active' AND ot.visibility = 'public'
                 AND ot.removed_at IS NULL AND ot.member_count >= ?4
                 AND (o.rank_score > s.rank_score
                      OR (o.rank_score = s.rank_score AND (o.rounds > s.rounds
                          OR (o.rounds = s.rounds AND o.team_id < s.team_id))))) + 1 AS rank
       FROM team_stats s JOIN team_teams t ON t.id = s.team_id
      WHERE s.team_id = ?1 AND s.win = ?2 AND s.rounds >= ?3 AND t.member_count >= ?4
        AND t.status = 'active' AND t.visibility = 'public' AND t.removed_at IS NULL`,
  )
    .bind(teamId, win, TEAM_LIMITS.roundsToRank, TEAM_LIMITS.minRanked)
    .first<{ rank: number }>();
  return r?.rank ?? null;
}

export interface BoardRow {
  team_id: string;
  rounds: number;
  correct: number;
  total: number;
  rank_score: number;
}

/** Top public ranked teams on a window (tie-break: more rounds, then id). */
export async function topTeams(env: Pick<Env, "DB">, win: "7d" | "all"): Promise<BoardRow[]> {
  const r = await env.DB.prepare(
    `SELECT s.team_id, s.rounds, s.correct, s.total, s.rank_score
       FROM team_stats s JOIN team_teams t ON t.id = s.team_id
      WHERE s.win = ?1 AND s.rounds >= ?2 AND t.status = 'active' AND t.visibility = 'public'
        AND t.removed_at IS NULL AND t.member_count >= ?3
      ORDER BY s.rank_score DESC, s.rounds DESC, s.team_id LIMIT ?4`,
  )
    .bind(win, TEAM_LIMITS.roundsToRank, TEAM_LIMITS.minRanked, TEAM_LIMITS.boardSize)
    .all<BoardRow>();
  return r.results;
}
