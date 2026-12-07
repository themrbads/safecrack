// Owned by workstream: head-to-head. Indexer handlers for the five duel instructions, registered in
// indexer/handlers.ts. They write `duels`, `duel_links` and `duel_pairs` (ADR 0024 B).
//
// Each statement owns its own columns, so any order and any replay gives the same rows. The
// instruction's args and accounts carry everything except picks (link) and scores (settle), which
// come from the event; when logs are truncated those columns stay NULL until a force reindex.
import { NO_KEY } from "@safecrack/shared/challenges";
import type { ChainHandlerCtx, ChainHandlerModule } from "../indexer/handlers";
import type { Value } from "../indexer/idl-coder";

const num = (v: Value | undefined): number => Number(v as number | bigint);
const orNull = (key: unknown): string | null =>
  typeof key === "string" && key !== NO_KEY ? key : null;

function event(ctx: ChainHandlerCtx, name: string): Record<string, Value> | null {
  return ctx.ix.events.find((e) => e.name === name)?.data ?? null;
}

/** The pair of the duel at `?1`, with the two wallets sorted; empty until both are known. */
const PAIR_OF = `SELECT MIN(challenger, COALESCE(accepted_by, invited)) AS lo,
                        MAX(challenger, COALESCE(accepted_by, invited)) AS hi
                 FROM duels WHERE address = ?1 AND challenger IS NOT NULL
                   AND COALESCE(accepted_by, invited) IS NOT NULL`;

/**
 * Recompute one pair from its duels (a count, never an increment, so a replay can't double it).
 * Only duels where both sides linked and the round wasn't voided count; refunds are not records.
 * The UPDATE branch skips rows whose values already match, so a replay writes nothing.
 */
export const PAIR_RECOMPUTE = `
INSERT INTO duel_pairs (a, b, wins_a, wins_b, ties, settled, last_at)
SELECT p.lo, p.hi,
  COALESCE(SUM(CASE WHEN d.winner = p.lo THEN 1 ELSE 0 END), 0),
  COALESCE(SUM(CASE WHEN d.winner = p.hi THEN 1 ELSE 0 END), 0),
  COALESCE(SUM(CASE WHEN d.winner IS NULL THEN 1 ELSE 0 END), 0),
  COUNT(*), MAX(d.settled_at)
FROM (${PAIR_OF}) p
JOIN duels d ON d.challenger IS NOT NULL AND COALESCE(d.accepted_by, d.invited) IS NOT NULL
  AND MIN(d.challenger, COALESCE(d.accepted_by, d.invited)) = p.lo
  AND MAX(d.challenger, COALESCE(d.accepted_by, d.invited)) = p.hi
  AND d.settled_at IS NOT NULL AND d.voided = 0
  AND d.challenger_score >= 0 AND d.opponent_score >= 0
WHERE p.lo IS NOT NULL
GROUP BY p.lo, p.hi
ON CONFLICT (a, b) DO UPDATE SET wins_a = excluded.wins_a, wins_b = excluded.wins_b,
  ties = excluded.ties, settled = excluded.settled, last_at = excluded.last_at
WHERE duel_pairs.wins_a != excluded.wins_a OR duel_pairs.wins_b != excluded.wins_b
  OR duel_pairs.ties != excluded.ties OR duel_pairs.settled != excluded.settled
  OR duel_pairs.last_at IS NOT excluded.last_at`;

export const duelHandlers: ChainHandlerModule = {
  create_duel(ctx) {
    const { tx, ix, writer } = ctx;
    const a = ix.args as Record<string, Value>;
    const created = event(ctx, "DuelCreated");
    const duel = ix.accounts.duel as string;
    writer.add(
      `INSERT INTO duels (address, pool, round, round_id, duel_id, challenger, invited, stake,
         rent_payer, created_sig, created_slot, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(address) DO UPDATE SET pool = excluded.pool, round = excluded.round,
         round_id = COALESCE(excluded.round_id, duels.round_id), duel_id = excluded.duel_id,
         challenger = excluded.challenger, invited = excluded.invited, stake = excluded.stake,
         rent_payer = excluded.rent_payer, created_sig = excluded.created_sig, created_slot = excluded.created_slot,
         created_at = excluded.created_at
       WHERE duels.created_sig IS NOT excluded.created_sig
         OR (duels.round_id IS NULL AND excluded.round_id IS NOT NULL)`,
      [
        duel,
        ix.accounts.pool,
        ix.accounts.round,
        created ? num(created.round_id) : null,
        String(a.duel_id),
        ix.accounts.challenger,
        orNull(a.opponent),
        num(a.stake),
        ix.accounts.payer,
        tx.signature,
        tx.slot,
        tx.blockTime,
      ],
    );
    // A settle seen before this create could not name the pair yet.
    writer.add(PAIR_RECOMPUTE, [duel]);
  },

  accept_duel(ctx) {
    const { tx, ix, writer } = ctx;
    const duel = ix.accounts.duel as string;
    writer.add(
      `INSERT INTO duels (address, accepted_by, accepted_sig, accepted_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(address) DO UPDATE SET accepted_by = excluded.accepted_by,
         accepted_sig = excluded.accepted_sig, accepted_at = excluded.accepted_at
       WHERE duels.accepted_sig IS NOT excluded.accepted_sig`,
      [duel, ix.accounts.opponent, tx.signature, tx.blockTime],
    );
    writer.add(PAIR_RECOMPUTE, [duel]);
  },

  link_duel_ticket(ctx) {
    const { tx, ix, writer } = ctx;
    const linked = event(ctx, "DuelTicketLinked");
    writer.add(
      `INSERT INTO duel_links (duel, player, ticket, picks, sig, linked_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(duel, player) DO UPDATE SET ticket = excluded.ticket,
         picks = COALESCE(excluded.picks, duel_links.picks), sig = excluded.sig,
         linked_at = excluded.linked_at
       WHERE duel_links.sig IS NOT excluded.sig
         OR (duel_links.picks IS NULL AND excluded.picks IS NOT NULL)`,
      [
        ix.accounts.duel,
        ix.accounts.player,
        ix.accounts.ticket,
        linked ? num(linked.picks) : null,
        tx.signature,
        tx.blockTime,
      ],
    );
  },

  settle_duel(ctx) {
    const { tx, ix, writer } = ctx;
    const duel = ix.accounts.duel as string;
    const s = event(ctx, "DuelSettled");
    writer.add(
      `INSERT INTO duels (address, settled_sig, settled_at, voided, challenger_score, opponent_score,
         winner, to_challenger, to_opponent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(address) DO UPDATE SET settled_sig = excluded.settled_sig,
         settled_at = excluded.settled_at, voided = excluded.voided,
         challenger_score = COALESCE(excluded.challenger_score, duels.challenger_score),
         opponent_score = COALESCE(excluded.opponent_score, duels.opponent_score),
         winner = COALESCE(excluded.winner, duels.winner),
         to_challenger = COALESCE(excluded.to_challenger, duels.to_challenger),
         to_opponent = COALESCE(excluded.to_opponent, duels.to_opponent)
       WHERE duels.settled_sig IS NOT excluded.settled_sig
         OR (duels.challenger_score IS NULL AND excluded.challenger_score IS NOT NULL)`,
      [
        duel,
        tx.signature,
        tx.blockTime,
        s?.voided ? 1 : 0,
        s ? num(s.challenger_score) : null,
        s ? num(s.opponent_score) : null,
        s ? orNull(s.winner) : null,
        s ? num(s.to_challenger) : null,
        s ? num(s.to_opponent) : null,
      ],
    );
    writer.add(PAIR_RECOMPUTE, [duel]);
  },

  cancel_duel(ctx) {
    const { tx, ix, writer } = ctx;
    writer.add(
      `INSERT INTO duels (address, cancelled_sig, cancelled_at) VALUES (?, ?, ?)
       ON CONFLICT(address) DO UPDATE SET cancelled_sig = excluded.cancelled_sig,
         cancelled_at = excluded.cancelled_at
       WHERE duels.cancelled_sig IS NOT excluded.cancelled_sig`,
      [ix.accounts.duel, tx.signature, tx.blockTime],
    );
  },
};
