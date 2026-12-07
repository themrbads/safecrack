// Owned by workstream: ai-assistant. One bounded read of a wallet's own settled tickets, shared by
// the player tools of a question. The wallet comes from the session, never from the model.
// Cost: one indexed range on tickets_by_owner_time (newest 200) joined to round_crowd by primary
// key, plus one read of those rounds' pools. Never scans `tickets`.
import { type CallAsset, LEG_OFF, LEGS, legAsset, pickedYes, type Tally } from "@safecrack/shared";
import { CLASSIC_LEGS, type LegConfig, parseLegs, pattern } from "../../insights/crowd";
import { type ToolContext, memoOf } from "./registry";

/** How many of a wallet's newest tickets the player tools look at. Every answer says so. */
export const PLAYER_TICKETS = 200;

export interface PlayerTicket {
  round: string;
  roundId: number | null;
  pool: string;
  mode: string;
  lockTs: number;
  day: string;
  picks: number;
  resultMask: number;
  majorityMask: number;
  decidedMask: number;
  /** Calls right among the live legs. */
  right: number;
  /** Live legs (a starter vault turns two off). */
  live: number;
  /** Per leg: asset, null when the leg is off. */
  assets: (CallAsset | null)[];
  /** Per leg: true when right, null when off. */
  hits: (boolean | null)[];
}

interface Row {
  round: string;
  picks: number;
  round_id: number | null;
  pool: string;
  mode: string;
  lock_ts: number;
  day: string | null;
  result_mask: number;
  majority_mask: number;
  decided_mask: number;
}

export async function loadPlayerTickets(ctx: ToolContext, wallet: string): Promise<PlayerTicket[]> {
  return memoOf(ctx, `tickets:${wallet}`, async () => {
    const db = ctx.env.DB;
    const rows = (
      await db
        .prepare(
          `SELECT t.round, t.picks, c.round_id, c.pool, c.mode, c.lock_ts, c.day, c.result_mask,
                  c.majority_mask, c.decided_mask
           FROM (SELECT round, picks, entry_slot, address FROM tickets
                 WHERE owner = ?1 AND entry_sig IS NOT NULL
                 ORDER BY entry_slot DESC, address DESC LIMIT ?2) t
           JOIN round_crowd c ON c.round = t.round
           WHERE c.state = 1 AND c.result_mask IS NOT NULL AND c.lock_ts > 0
           ORDER BY c.lock_ts DESC, t.address DESC`,
        )
        .bind(wallet, PLAYER_TICKETS)
        .all<Row>()
    ).results;
    if (rows.length === 0) return [];
    const pools = [...new Set(rows.map((r) => r.pool))];
    const poolRows = (
      await db
        .prepare(
          `SELECT address, kind, legs FROM pools WHERE address IN (SELECT value FROM json_each(?1))`,
        )
        .bind(JSON.stringify(pools))
        .all<{ address: string; kind: number; legs: string }>()
    ).results;
    const legsOf = new Map<string, { kind: number; legs: LegConfig[] }>(
      poolRows.map((p) => [p.address, { kind: p.kind, legs: parseLegs(p.legs) }]),
    );
    return rows.map((r) => {
      const p = legsOf.get(r.pool) ?? { kind: 0, legs: CLASSIC_LEGS };
      const assets: (CallAsset | null)[] = [];
      const hits: (boolean | null)[] = [];
      let right = 0;
      let live = 0;
      for (let i = 0; i < LEGS; i++) {
        const leg = p.legs[i];
        if (!leg || leg.kind === LEG_OFF) {
          assets.push(null);
          hits.push(null);
          continue;
        }
        const ok = pickedYes(r.picks, i) === pickedYes(r.result_mask, i);
        assets.push(legAsset(leg, p.kind));
        hits.push(ok);
        live++;
        if (ok) right++;
      }
      return {
        round: r.round,
        roundId: r.round_id,
        pool: r.pool,
        mode: r.mode,
        lockTs: r.lock_ts,
        day: r.day ?? "",
        picks: r.picks,
        resultMask: r.result_mask,
        majorityMask: r.majority_mask,
        decidedMask: r.decided_mask,
        right,
        live,
        assets,
        hits,
      };
    });
  });
}

export const WINDOWS = { "7d": 7, "30d": 30, all: null } as const;
export type WindowKey = keyof typeof WINDOWS;

export function inWindow(t: PlayerTicket, window: WindowKey, now: number): boolean {
  const days = WINDOWS[window];
  return days === null || t.lockTs >= now - days * 86_400;
}

export const tallyOf = (correct: number, total: number): Tally & { pct: number | null } => ({
  correct,
  total,
  pct: total === 0 ? null : Math.round((correct / total) * 1000) / 10,
});

/** Calls right and total over live legs, optionally for one asset. */
export function callTally(tickets: readonly PlayerTicket[], asset?: CallAsset) {
  let correct = 0;
  let total = 0;
  for (const t of tickets) {
    t.hits.forEach((h, i) => {
      if (h === null) return;
      if (asset && t.assets[i] !== asset) return;
      total++;
      if (h) correct++;
    });
  }
  return tallyOf(correct, total);
}

export const resultPattern = (t: PlayerTicket) => pattern(t.resultMask);
export const picksPattern = (t: PlayerTicket) => pattern(t.picks);
