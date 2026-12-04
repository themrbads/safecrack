// Owned by workstream: insights. The crowd's record (roadmap 6.1) and player-vs-crowd compare
// (6.3). Both read precomputed rows: crowd_daily for the record, and for compare one indexed
// read of a wallet's tickets joined to round_crowd (never all tickets).
import { LEGS, percent, pickedYes, type Tally, wilsonLowerBound } from "@safecrack/shared";

interface DailyRow {
  day: string;
  asset: string;
  mode: string;
  rounds: number;
  calls: number;
  majority_right: number;
  consensus_calls: number;
  consensus_right: number;
  ties: number;
  tickets: number;
  perfect: number;
}

const tally = (correct: number, total: number): Tally => ({ correct, total });
const show = (t: Tally) => ({ ...t, pct: percent(t) });

/** The crowd's record over the last `days` days (UTC), from crowd_daily. */
export async function crowdRecord(db: D1Database, days: number, now: number, mode?: string) {
  const from = new Date((now - (days - 1) * 86_400) * 1000).toISOString().slice(0, 10);
  const rows = (
    await db
      .prepare(
        `SELECT day, asset, mode, rounds, calls, majority_right, consensus_calls, consensus_right,
                ties, tickets, perfect
         FROM crowd_daily WHERE day >= ? ${mode ? "AND mode = ?" : ""} ORDER BY day`,
      )
      .bind(...(mode ? [from, mode] : [from]))
      .all<DailyRow>()
  ).results;
  const sum = (list: DailyRow[]) =>
    list.reduce(
      (a, r) => ({
        rounds: a.rounds + r.rounds,
        calls: a.calls + r.calls,
        right: a.right + r.majority_right,
        consensusCalls: a.consensusCalls + r.consensus_calls,
        consensusRight: a.consensusRight + r.consensus_right,
        ties: a.ties + r.ties,
        tickets: a.tickets + r.tickets,
        perfect: a.perfect + r.perfect,
      }),
      {
        rounds: 0,
        calls: 0,
        right: 0,
        consensusCalls: 0,
        consensusRight: 0,
        ties: 0,
        tickets: 0,
        perfect: 0,
      },
    );
  const all = rows.filter((r) => r.asset === "ALL");
  const total = sum(all);
  const group = (key: (r: DailyRow) => string, list: DailyRow[]) => {
    const by = new Map<string, DailyRow[]>();
    for (const r of list) by.set(key(r), [...(by.get(key(r)) ?? []), r]);
    return [...by].map(([k, l]) => {
      const s = sum(l);
      return { key: k, rounds: s.rounds, majority: show(tally(s.right, s.calls)) };
    });
  };
  const byDay = new Map<string, DailyRow[]>();
  for (const r of all) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
  return {
    from,
    days,
    rounds: total.rounds,
    tickets: total.tickets,
    // How often the majority call was right, and how often the side with fewer tickets was.
    majority: show(tally(total.right, total.calls)),
    minority: show(tally(total.calls - total.right, total.calls)),
    ties: total.ties,
    // Calls where 70%+ of tickets agreed, and how those went.
    consensus: show(tally(total.consensusRight, total.consensusCalls)),
    // Vaults where a ticket made of every majority call would have hit all five decided calls.
    perfectRounds: total.perfect,
    byAsset: group(
      (r) => r.asset,
      rows.filter((r) => r.asset !== "ALL"),
    ).map(({ key, ...v }) => ({
      asset: key,
      ...v,
    })),
    byMode: group((r) => r.mode, all).map(({ key, ...v }) => ({ mode: key, ...v })),
    daily: [...byDay].map(([day, l]) => {
      const s = sum(l);
      return { day, rounds: s.rounds, majority: show(tally(s.right, s.calls)) };
    }),
  };
}

export interface TicketVsCrowd {
  owner: string;
  round: string;
  picks: number;
  majority_mask: number;
  decided_mask: number;
  result_mask: number;
}

/** Most recent tickets one compare reads per wallet (about two days of every vault). */
export const COMPARE_TICKETS = 200;

/** Settled tickets of `wallets` since `from`, with the crowd of their round. One indexed query. */
export async function ticketsVsCrowd(
  db: D1Database,
  wallets: string[],
  from: number,
): Promise<TicketVsCrowd[]> {
  const stmts = wallets.map((w) =>
    db
      .prepare(
        // The newest COMPARE_TICKETS tickets first (an index range on tickets_by_owner_time),
        // then their rounds by primary key: at most ~2 × COMPARE_TICKETS rows read per wallet.
        `SELECT t.owner, t.round, t.picks, c.majority_mask, c.decided_mask, c.result_mask
         FROM (SELECT owner, round, picks, entry_slot FROM tickets
               WHERE owner = ? AND entry_sig IS NOT NULL
               ORDER BY entry_slot DESC, address DESC LIMIT ?) t
         JOIN round_crowd c ON c.round = t.round
         WHERE c.state = 1 AND c.result_mask IS NOT NULL AND c.lock_ts >= ?
         ORDER BY t.entry_slot DESC`,
      )
      .bind(w, COMPARE_TICKETS, from),
  );
  if (stmts.length === 0) return [];
  const res = await db.batch<TicketVsCrowd>(stmts);
  return res.flatMap((r) => r.results);
}

const bit = (m: number, i: number) => ((m >> i) & 1) === 1;

/** One wallet's calls next to the crowd's, over the same rounds. */
export function playerVsCrowd(tickets: readonly TicketVsCrowd[]) {
  const you = tally(0, 0);
  const crowd = tally(0, 0);
  const withMajority = tally(0, 0);
  const against = tally(0, 0);
  let tieCalls = 0;
  let perfect = 0;
  const rounds = new Set<string>();
  for (const t of tickets) {
    let right = 0;
    for (let i = 0; i < LEGS; i++) {
      const ok = pickedYes(t.picks, i) === bit(t.result_mask, i);
      if (ok) right++;
      if (!bit(t.decided_mask, i)) {
        tieCalls++;
        continue;
      }
      const side = pickedYes(t.picks, i) === bit(t.majority_mask, i) ? withMajority : against;
      side.total++;
      if (ok) side.correct++;
    }
    you.total += LEGS;
    you.correct += right;
    if (right === LEGS) perfect++;
    if (!rounds.has(t.round)) {
      rounds.add(t.round);
      for (let i = 0; i < LEGS; i++) {
        if (!bit(t.decided_mask, i)) continue;
        crowd.total++;
        if (bit(t.majority_mask, i) === bit(t.result_mask, i)) crowd.correct++;
      }
    }
  }
  return {
    rounds: rounds.size,
    tickets: tickets.length,
    perfectTickets: perfect,
    you: { ...show(you), wilson: Math.round(wilsonLowerBound(you.correct, you.total) * 100) },
    crowd: show(crowd),
    // Calls where you sided with the majority / went against it, and how those did.
    withMajority: {
      ...show(withMajority),
      share: percent(tally(withMajority.total, withMajority.total + against.total)),
    },
    againstMajority: show(against),
    tieCalls,
  };
}

/** Two wallets over the rounds both played: accuracy of each on those rounds only. */
export function sharedRounds(a: readonly TicketVsCrowd[], b: readonly TicketVsCrowd[]) {
  const inB = new Set(b.map((t) => t.round));
  const inA = new Set(a.map((t) => t.round));
  const acc = (list: readonly TicketVsCrowd[], keep: Set<string>) => {
    const t = tally(0, 0);
    for (const x of list) {
      if (!keep.has(x.round)) continue;
      t.total += LEGS;
      for (let i = 0; i < LEGS; i++)
        if (pickedYes(x.picks, i) === bit(x.result_mask, i)) t.correct++;
    }
    return show(t);
  };
  const shared = new Set([...inA].filter((r) => inB.has(r)));
  return { rounds: shared.size, you: acc(a, shared), them: acc(b, shared) };
}
