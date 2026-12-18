// Sign-up: entry rules are data (ADR 0020 B), checked by the shared `checkEntry` on register and
// on every tournament read for the signed-in viewer, so the page can say "You need level 3"
// before they try. Registration is idempotent (primary key) and one wallet gets one entry.
import {
  checkEntry,
  type PlayerFacts,
  type RuleCheck,
  type TournamentView,
} from "@safecrack/shared";
import { GLOBAL_SCOPE } from "@safecrack/shared/safety";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { activeSanctions, sanctionFor } from "../safety/sanctions";
import { entryOf, type TournamentRow, toView } from "./store";

interface FactsRow {
  level: number | null;
  tickets: number;
  registered: number;
  invited: number;
  in_community: number;
}

/** Everything the rules ask about one wallet, in one D1 read plus the cached sanctions check. */
export async function playerFacts(
  env: Env,
  t: TournamentRow,
  wallet: string | null,
): Promise<{ facts: PlayerFacts; registered: boolean }> {
  if (!wallet) {
    return {
      facts: {
        signedIn: false,
        level: 0,
        tickets: 0,
        inCommunity: false,
        invited: false,
        sanctioned: false,
      },
      registered: false,
    };
  }
  const [row, sanctions] = await Promise.all([
    env.DB.prepare(
      `SELECT (SELECT level FROM player_progress WHERE wallet = ?1) AS level,
              (SELECT COUNT(*) FROM (SELECT 1 FROM tickets WHERE owner = ?1 LIMIT 1000)) AS tickets,
              EXISTS (SELECT 1 FROM tournament_entries WHERE tournament_id = ?2 AND wallet = ?1) AS registered,
              EXISTS (SELECT 1 FROM tournament_invites WHERE tournament_id = ?2 AND wallet = ?1) AS invited,
              EXISTS (SELECT 1 FROM community_members
                       WHERE community_id = ?3 AND wallet = ?1 AND status = 'active') AS in_community`,
    )
      .bind(wallet, t.id, entryOf(t).communityId ?? "")
      .first<FactsRow>(),
    activeSanctions(env, wallet),
  ]);
  const scope = `tournament:${t.id}`;
  return {
    facts: {
      signedIn: true,
      level: row?.level ?? 1,
      tickets: row?.tickets ?? 0,
      inCommunity: row?.in_community === 1,
      invited: row?.invited === 1,
      sanctioned: !!sanctionFor(sanctions, scope) || !!sanctionFor(sanctions, GLOBAL_SCOPE),
    },
    registered: row?.registered === 1,
  };
}

export interface YouView {
  signedIn: boolean;
  registered: boolean;
  canRegister: boolean;
  checks: RuleCheck[];
}

export async function youFor(
  env: Env,
  t: TournamentRow,
  view: TournamentView,
  wallet: string | null,
  now: number,
): Promise<YouView> {
  const { facts, registered } = await playerFacts(env, t, wallet);
  const checks = checkEntry(view, t.entrants, facts, now);
  // Already in: the rules only matter for someone who could still join.
  const canRegister = !registered && checks.every((c) => c.ok);
  return { signedIn: facts.signedIn, registered, canRegister, checks };
}

/**
 * Register `wallet`. Returns false when it was already registered (the call is a no-op then).
 * Throws 403 with the failed rule lines when the player can't join, 409 when the vault filled
 * up between the check and the insert.
 */
export async function register(
  env: Env,
  t: TournamentRow,
  wallet: string,
  now: number,
): Promise<{ created: boolean; checks: RuleCheck[] }> {
  const view = toView(t);
  const { facts, registered } = await playerFacts(env, t, wallet);
  if (registered) return { created: false, checks: [] };
  const checks = checkEntry(view, t.entrants, facts, now);
  if (!checks.every((c) => c.ok)) {
    throw new ApiException("forbidden", checks.find((c) => !c.ok)?.text ?? "You can't join", {
      checks,
    });
  }
  const max = entryOf(t).maxEntrants ?? Number.MAX_SAFE_INTEGER;
  // The insert itself enforces the cap, so two players racing for the last place can't both get it.
  const [ins] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO tournament_entries (tournament_id, wallet, registered_at)
       SELECT ?1, ?2, ?3
        WHERE (SELECT COUNT(*) FROM tournament_entries WHERE tournament_id = ?1) < ?4
       ON CONFLICT (tournament_id, wallet) DO NOTHING`,
    ).bind(t.id, wallet, now, max),
    env.DB.prepare(
      `INSERT INTO tournament_scores (tournament_id, wallet, updated_at)
       SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM tournament_entries WHERE tournament_id = ?1 AND wallet = ?2)
       ON CONFLICT (tournament_id, wallet) DO NOTHING`,
    ).bind(t.id, wallet, now),
    env.DB.prepare(
      `UPDATE tournaments SET entrants = (SELECT COUNT(*) FROM tournament_entries WHERE tournament_id = ?1),
              updated_at = ?2 WHERE id = ?1`,
    ).bind(t.id, now),
  ]);
  if ((ins?.meta.changes ?? 0) === 0) {
    // A double submit: the other request already seated this wallet, which is a success.
    const again = await playerFacts(env, t, wallet);
    if (again.registered) return { created: false, checks: [] };
    throw new ApiException("conflict", "The vault is full", {
      checks: [{ rule: "full", ok: false, text: "The vault is full" }],
    });
  }
  return { created: true, checks };
}
