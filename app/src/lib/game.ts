// Game rules the screens share: scoring, outcomes, round status and the ticket a buy expects.
// Pure functions only, so they are easy to test.

import { FEEDS, type Draft, type GameState, type HistoryEntry, type Leg, type Round } from "./types";
import { LEG_OFF, offMask } from "@safecrack/shared";
import { pct } from "./format";

export const FIVE = [0, 1, 2, 3, 4] as const;
export const EMPTY: Draft = [null, null, null, null, null];
export const LAST_CALL = 60; // seconds before the lock when the timer turns to the signal colour
export const HANDOFF = 10; // under this, a new ticket goes into the following vault instead
export const MILESTONES = [300, 60, 30, 10];
// A ticket waits this long before it is sent, with an Undo button, so a wrong tap costs
// nothing. Sending is irreversible on chain; waiting a moment first is what makes undo possible.
export const UNDO_SECS = 3;

export const bit = (mask: number, i: number) => (mask >> i) & 1;
export const score = (picks: number, mask: number) => FIVE.filter((i) => bit(picks, i) === bit(mask, i)).length;
export const toMask = (picks: Draft) => picks.reduce<number>((m, p, i) => (p ? m | (1 << i) : m), 0);

/** Beginner vaults (LEG_OFF, ADR 0004 A): which calls are live, and a draft with the off ones
 *  pinned to "no" (the program rejects a "yes" on an off call). */
export function liveCalls(legs: readonly Pick<Leg, "kind">[]) {
  const off = offMask(legs);
  const live = FIVE.filter((i) => !bit(off, i));
  return { off, live, count: live.length, isOff: (i: number) => bit(off, i) === 1 };
}
export const pinOff = (picks: Draft, off: number): Draft => picks.map((p, i) => (bit(off, i) ? false : p)) as unknown as Draft;
/** Calls of one asset that ask "moves more than X bps" are nested: a yes on a bigger band is a yes on
 *  every smaller band, so only 5 of the 16 answers to 4 such calls can ever win. Returns, for call i,
 *  the live calls it forces to yes (`smaller`) or, as a no, to no (`bigger`). */
export function nestedWith(legs: readonly Pick<Leg, "kind" | "a" | "bps">[], i: number) {
  const me = legs[i];
  const same = (j: number) => j !== i && legs[j]?.kind === 2 && me?.kind === 2 && legs[j]?.a === me.a;
  const idx = FIVE.filter(same);
  return {
    smaller: idx.filter((j) => (legs[j]?.bps ?? 0) < (me?.bps ?? 0)),
    bigger: idx.filter((j) => (legs[j]?.bps ?? 0) > (me?.bps ?? 0)),
  };
}

/** The draft after answering call `i`: yes also answers the smaller bands of that asset yes, no
 *  answers the bigger bands no, so the player can't build a ticket that can never win. */
export function applyPick(picks: Draft, legs: readonly Pick<Leg, "kind" | "a" | "bps">[], i: number, v: boolean): Draft {
  const { smaller, bigger } = nestedWith(legs, i);
  const forced = v ? smaller : bigger;
  return picks.map((p, j) => (j === i ? v : forced.includes(j as (typeof FIVE)[number]) ? v : p)) as unknown as Draft;
}

export const holds = (s: GameState, owner: string | undefined, roundId: number, picks: number) =>
  s.tickets.some((t) => t.roundId === roundId && t.owner === owner && t.picks === picks);

/** Where each number must have got to once a confirmed ticket shows on the server. */
export interface Expectation {
  sig: string;
  owner: string;
  roundId: number;
  picks: number;
  poster: string | null;
  at: number;
  tickets: number;
  stakes: number;
  pickCount: number;
  usdc: number | null;
}

// A ticket that is confirmed on chain shows at once, even though the round server can lag:
// its reads aren't one snapshot, so the balance, the ticket list and the round's counts can
// each catch up at a different moment. `expect` records where each number must have got to;
// we show whichever is further along, server or expectation, until the server has it all.
export function expectAfterBuy(
  s: GameState,
  owner: string,
  { sig, roundId, picks, poster }: { sig: string; roundId: number; picks: number; poster?: string | null },
): Expectation {
  const r = s.taking.find((x) => x.id === roundId);
  return {
    sig,
    owner,
    roundId,
    picks,
    poster: poster ?? null,
    at: Date.now(),
    tickets: (r?.tickets ?? 0) + 1,
    stakes: (r?.stakes ?? 0) + s.pool.stake,
    pickCount: (r?.pickCounts[picks] ?? 0) + 1,
    usdc: s.me ? s.me.usdc - s.pool.stake : null,
  };
}

export const caughtUp = (st: GameState, e: Expectation) => {
  const r = st.taking.find((x) => x.id === e.roundId);
  return (!r || r.tickets >= e.tickets) && (e.usdc == null || !st.me || st.me.usdc <= e.usdc) && holds(st, e.owner, e.roundId, e.picks);
};

export function withExpected(st: GameState, expected: Expectation[]): GameState {
  return expected.reduce((acc, e) => {
    const taking = acc.taking.map((r) =>
      r.id !== e.roundId
        ? r
        : {
            ...r,
            tickets: Math.max(r.tickets, e.tickets),
            stakes: Math.max(r.stakes, e.stakes),
            pickCounts: r.pickCounts.map((c, i) => (i === e.picks ? Math.max(c, e.pickCount) : c)),
          },
    );
    const tickets = holds(acc, e.owner, e.roundId, e.picks)
      ? acc.tickets
      : [...acc.tickets, { address: e.sig, roundId: e.roundId, owner: e.owner, picks: e.picks, poster: e.poster }];
    const me = acc.me && e.usdc != null ? { ...acc.me, usdc: Math.min(acc.me.usdc, e.usdc) } : acc.me;
    // biome-ignore lint/performance/noAccumulatingSpread: a handful of pending tickets at most
    return { ...acc, taking, tickets, me };
  }, st);
}

export type Outcome =
  | { kind: "old" | "in"; back?: undefined; score?: undefined; cut?: undefined; round?: undefined }
  | { kind: "live"; score: number | null; back?: undefined; cut?: undefined; round?: undefined }
  | { kind: "refund"; back: number; round: Round; score?: undefined; cut?: undefined }
  | { kind: "won"; back: number; cut: number; score: number; round: Round }
  | { kind: "lost"; back: 0; score: number; round: Round; cut?: undefined };

/** What a ticket you bought came to, from the rounds the server reports. */
export function outcome(entry: HistoryEntry, s: GameState): Outcome {
  if (entry.pool !== s.pool.address) return { kind: "old" };
  if (s.taking.some((r) => r.id === entry.roundId)) return { kind: "in" };
  if (s.running?.id === entry.roundId)
    return {
      kind: "live",
      score: s.running.liveMask == null ? null : score(entry.picks, s.running.liveMask),
    };
  const r = s.recent.find((x) => x.id === entry.roundId);
  if (!r) return { kind: "old" };
  if (r.state === 2) return { kind: "refund", back: s.pool.stake, round: r };
  const sc = score(entry.picks, r.result ?? 0);
  if (r.winners > 0 && sc === r.paidScore) {
    const cut = entry.poster ? Math.floor((r.share * s.pool.posterCutBps) / 10_000) : 0;
    return { kind: "won", back: r.share - cut, cut, score: sc, round: r };
  }
  return { kind: "lost", back: 0, score: sc, round: r };
}

/** `assets` names the pool's feeds (special vaults); the main pool's are SOL then BTC. */
export function legHelp(leg: Leg, assets: readonly string[] = FEEDS) {
  if (leg.kind === LEG_OFF) return "This call is off in this vault. Every ticket says no to it, so it never decides a win.";
  const a = assets[leg.a];
  if (leg.kind === 0) return `Yes if ${a} is higher when the vault settles than at the lock.`;
  if (leg.kind === 1) return `Yes if ${a}'s percent change from lock to settle is bigger than ${assets[leg.b]}'s.`;
  if (leg.kind === 2) return `Yes if ${a} moves more than ${(leg.bps / 100).toFixed(2)}% between lock and settle, up or down.`;
  return "Yes or no is set when the vault settles.";
}

/** What the live prices say about one call right now. */
export function evidence(leg: Leg, move: (i: number) => number | null) {
  if (leg.kind === LEG_OFF) return "Off in this vault";
  const a = move(leg.a);
  if (a == null) return "Waiting for prices";
  if (leg.kind === 0) return `${FEEDS[leg.a]} ${pct(a, 3)}`;
  if (leg.kind === 1) {
    const b = move(leg.b);
    return b == null ? "Waiting for prices" : `${FEEDS[leg.a]} ${pct(a, 3)} vs ${FEEDS[leg.b]} ${pct(b, 3)}`;
  }
  if (leg.kind === 2) return `${FEEDS[leg.a]} moved ${Math.abs(a).toFixed(3)}% of ${(leg.bps / 100).toFixed(2)}%`;
  return "";
}

export interface Status {
  kind: "open" | "locking" | "locked" | "cancelled" | "paid" | "settled";
  text: string;
  carried?: boolean;
}

/** Where a round stands, as the one status vocabulary used everywhere. A vault past its lock
 *  time that the server still lists as open is "Locking": the crank is closing it. */
export function roundStatus(r: Round, s: GameState, now?: number): Status {
  if (s.taking.some((x) => x.id === r.id))
    return now != null && now >= r.lock ? { kind: "locking", text: "Locking" } : { kind: "open", text: "Open" };
  if (s.running?.id === r.id) return { kind: "locked", text: "Locked" };
  if (r.state === 2) return { kind: "cancelled", text: "Cancelled" };
  if (r.winners > 0) return { kind: "paid", text: "Paid out" };
  return { kind: "settled", text: "Settled", carried: true };
}

export interface Target {
  round: Round | null;
  handoff: Round | null;
}

/** The round a new ticket goes into: the next to lock, unless it locks in under ten seconds. */
export function targetOf(s: GameState, now: number): Target {
  const [a, b] = s.taking;
  if (!a) return { round: null, handoff: null };
  if (a.lock - now < HANDOFF && b) return { round: b, handoff: a };
  return { round: a, handoff: null };
}

/** Share of tickets in `round` that said yes to call `i`, in percent, or null with too few tickets. */
export function yesShare(round: Round, i: number, min = 3): number | null {
  if (round.tickets < min) return null;
  const yes = round.pickCounts.reduce((sum, c, p) => sum + (bit(p, i) ? c : 0), 0);
  return Math.round((100 * yes) / round.tickets);
}

export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
