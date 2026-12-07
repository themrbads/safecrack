// Owned by workstream: teams. Registers the `team` scope policy and the `team` content adapter
// (report a team, take it down, restore it) and defines the cron job. Import this module for its
// side effects (routes/teams.ts does).
import type { Job } from "../jobs";
import { rebuildScope } from "../leaderboards/rebuild";
import { registerContentAdapter } from "./deps";
import { matchesTick } from "./matches";
import "./policy";
import { rollupPage, scoreNextRounds } from "./rounds";
import { setRemoved, teamById } from "./store";

registerContentAdapter("team", {
  async describe(env, id) {
    const t = await teamById(env, id);
    if (!t) return null;
    return {
      author: t.created_by,
      scope: { kind: "team", id: t.id },
      text: [t.name, t.tag, t.bio].join("\n"),
      createdAt: t.created_at,
      url: `/team/${t.slug}`,
      removed: t.removed_at !== null,
    };
  },
  async remove(env, id) {
    await setRemoved(env, id, true);
  },
  async restore(env, id) {
    await setRemoved(env, id, false);
  },
});

/** D1 calls the member-board rebuild needs (4 periods, 2 batches each) plus its own reads. */
const BOARD_CALLS = 12;

/**
 * Cron, only with FEATURE_TEAMS=on, on minutes 3, 13, 23, ...: score settled rounds (about 3 D1
 * calls each, 2 at most), advance team matches (2 + 3 per live match, 2 at most), one page of the
 * stats rollup (3 calls), and, when the tick's D1 budget has room, one dirty team's member board.
 * Nothing here calls out to the network.
 */
export const teamsJob: Job = {
  name: "teams",
  due: (minute) => minute % 10 === 3,
  async run(env, _ctx, scheduledTime, budget) {
    if (env.FEATURE_TEAMS !== "on") return;
    const now = Math.floor(scheduledTime / 1000);
    await scoreNextRounds(env, now, 2);
    await matchesTick(env, now, 2, budget);
    await rollupPage(env, now);
    if (budget && budget.d1.remaining < BOARD_CALLS + 2) return;
    const dirty = await env.DB.prepare(
      `SELECT id FROM team_teams WHERE board_dirty_at > board_built_at AND status = 'active'
        AND removed_at IS NULL ORDER BY board_dirty_at LIMIT 1`,
    ).first<{ id: string }>();
    if (!dirty) return;
    const members = await env.DB.prepare(
      "SELECT wallet FROM team_members WHERE team_id = ?1 AND status = 'active'",
    )
      .bind(dirty.id)
      .all<{ wallet: string }>();
    await rebuildScope(
      env.DB,
      `team:${dirty.id}`,
      members.results.map((m) => m.wallet),
      now,
    );
    await env.DB.prepare("UPDATE team_teams SET board_built_at = ?2 WHERE id = ?1")
      .bind(dirty.id, now)
      .run();
  },
};
