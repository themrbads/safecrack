// Owned by workstream: realtime. Pure functions that turn inputs (shared events, chain reads,
// timers) into protocol messages. The VaultRoom DO numbers them, stores them and sends them.
import type { SafecrackEvent } from "@safecrack/shared/events";
import type {
  CrowdMessage,
  LiveRound,
  LiveTicket,
  PotMessage,
  RoundMessage,
  RoundStatus,
  TicketMessage,
  VaultView,
} from "@safecrack/shared/realtime";
import { ROUND_SETTLED, ROUND_VOID } from "@safecrack/shared/domain";
import type { ChainRound, ChainTicket, ChainVault } from "./chain";

type Unseq<T> = T extends unknown ? Omit<T, "seq"> : never;
/** An event message before the room gives it a seq. */
export type Draft = Unseq<TicketMessage | PotMessage | CrowdMessage | RoundMessage>;

export type KnownTicket = (ticket: string) => LiveTicket["status"] | null;

export function emptyView(pool: string): VaultView {
  return {
    pool,
    stake: null,
    carry: "0",
    rounds: [],
    tickets: [],
    watchers: 0,
    chainSyncedAt: null,
  };
}

const zeros = () => Array.from({ length: 32 }, () => 0);
const isLive = (r: LiveRound) => r.status === "open" || r.status === "locked";

function potDraft(view: VaultView, roundId: string, carry: bigint, stakes: bigint): Draft {
  const r = view.rounds.find((x) => x.roundId === roundId);
  const before = BigInt(view.carry) + BigInt(r?.stakes ?? "0");
  const total = carry + stakes;
  return {
    t: "pot",
    roundId,
    carry: carry.toString(),
    stakes: stakes.toString(),
    total: total.toString(),
    delta: (total - before).toString(),
  };
}

function carryDrafts(view: VaultView, carry: bigint): Draft[] {
  if (carry.toString() === view.carry) return [];
  return view.rounds.filter(isLive).map((r) => potDraft(view, r.roundId, carry, BigInt(r.stakes)));
}

/** A ticket that just landed on chain: stream it and bump the crowd and pot of its round. */
function confirmedTicketDrafts(
  view: VaultView,
  t: Omit<LiveTicket, "status" | "at">,
  now: number,
): Draft[] {
  const drafts: Draft[] = [{ t: "ticket", ticket: { ...t, status: "confirmed", at: now } }];
  const r = view.rounds.find((x) => x.roundId === t.roundId);
  if (!r || !isLive(r)) return drafts; // unknown round: the next chain read fills it in
  const pickCounts = [...r.pickCounts];
  pickCounts[t.picks] = (pickCounts[t.picks] ?? 0) + 1;
  drafts.push({ t: "crowd", roundId: r.roundId, tickets: r.tickets + 1, pickCounts });
  if (view.stake !== null) {
    drafts.push(
      potDraft(view, r.roundId, BigInt(view.carry), BigInt(r.stakes) + BigInt(view.stake)),
    );
  }
  return drafts;
}

/** Messages for one shared event. Idempotent per ticket via `known`; dedupe by event id upstream. */
export function eventDrafts(
  view: VaultView,
  ev: SafecrackEvent,
  known: KnownTicket,
  now: number,
): Draft[] {
  switch (ev.type) {
    case "TicketSubmitted": {
      const d = ev.data;
      const status = known(d.ticket);
      const t = { ticket: d.ticket, owner: d.owner, roundId: d.roundId, picks: d.picks };
      if (ev.source === "app") {
        // Optimistic: relayed but not on chain yet. Counts move only when it confirms.
        if (status) return [];
        return [{ t: "ticket", ticket: { ...t, status: "pending", at: now } }];
      }
      if (status === "confirmed") return [];
      return confirmedTicketDrafts(view, t, now);
    }
    case "TicketConfirmed": {
      const d = ev.data as typeof ev.data & { picks?: number };
      const status = known(d.ticket);
      if (status === "confirmed") return [];
      const pending = status === "pending" && view.tickets.find((x) => x.ticket === d.ticket);
      if (pending) return confirmedTicketDrafts(view, { ...pending, owner: d.owner }, now);
      // Never relayed (or relayed and already dropped): the indexer sends the picks along.
      if (d.picks === undefined) return [];
      const t = { ticket: d.ticket, owner: d.owner, roundId: d.roundId, picks: d.picks };
      return confirmedTicketDrafts(view, t, now);
    }
    case "VaultOpened": {
      const d = ev.data;
      if (view.rounds.some((r) => r.roundId === d.roundId)) return [];
      const round: LiveRound = {
        roundId: d.roundId,
        lockTs: d.lockTs,
        endTs: d.endTs,
        status: now / 1000 >= d.lockTs ? "locked" : "open",
        tickets: 0,
        stakes: "0",
        pickCounts: zeros(),
        resultMask: null,
        pot: null,
        winners: null,
      };
      return [{ t: "round", round }];
    }
    case "VaultLocked": {
      const r = view.rounds.find((x) => x.roundId === ev.data.roundId);
      return r && r.status === "open" ? [{ t: "round", round: { ...r, status: "locked" } }] : [];
    }
    case "VaultSettled": {
      const d = ev.data;
      const r = view.rounds.find((x) => x.roundId === d.roundId);
      if (!r || r.status === "settled") return [];
      return [
        {
          t: "round",
          round: {
            ...r,
            status: "settled",
            resultMask: d.resultMask,
            pot: d.pot,
            winners: d.winners,
          },
        },
      ];
    }
    case "VaultVoided": {
      const r = view.rounds.find((x) => x.roundId === ev.data.roundId);
      return r && r.status !== "voided" ? [{ t: "round", round: { ...r, status: "voided" } }] : [];
    }
    case "PrizePoolUpdated":
      return carryDrafts(view, BigInt(ev.data.carry));
    case "PotFunded":
      return carryDrafts(view, BigInt(view.carry) + BigInt(ev.data.amount));
    default:
      return [];
  }
}

function statusOf(r: ChainRound, now: number): RoundStatus {
  if (r.state === ROUND_SETTLED) return "settled";
  if (r.state === ROUND_VOID) return "voided";
  return now / 1000 >= r.lockTs ? "locked" : "open";
}

export function liveRoundFromChain(r: ChainRound, now: number): LiveRound {
  const status = statusOf(r, now);
  return {
    roundId: r.id.toString(),
    lockTs: r.lockTs,
    endTs: r.endTs,
    status,
    tickets: r.tickets,
    stakes: r.stakes.toString(),
    pickCounts: r.pickCounts,
    resultMask: r.hasResult ? r.resultMask : null,
    pot: status === "settled" ? r.pot.toString() : null,
    winners: status === "settled" ? r.winners : null,
  };
}

/** Round ids whose ticket count on chain is above what the room has seen. */
export function roundsWithNewTickets(view: VaultView, chain: ChainVault): string[] {
  const out: string[] = [];
  for (const [id, r] of chain.rounds) {
    const mine = view.rounds.find((x) => x.roundId === id);
    if (r.tickets > (mine?.tickets ?? 0) && r.state !== ROUND_VOID) out.push(id);
  }
  return out;
}

/**
 * Messages that bring `view` in line with a chain read. Chain values are absolute, so this
 * also repairs any drift from missed or doubled events.
 */
export function chainDrafts(
  view: VaultView,
  chain: ChainVault,
  newTickets: ChainTicket[],
  roundIdByAddress: Map<string, string>,
  known: KnownTicket,
  now: number,
): Draft[] {
  const drafts: Draft[] = [];
  for (const t of newTickets) {
    if (known(t.ticket) === "confirmed") continue;
    const roundId = roundIdByAddress.get(t.round);
    if (!roundId) continue;
    drafts.push({
      t: "ticket",
      ticket: {
        ticket: t.ticket,
        owner: t.owner,
        roundId,
        picks: t.picks,
        status: "confirmed",
        at: now,
      },
    });
  }

  const carry = chain.pool.carry;
  const ids = [...chain.rounds.keys()].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  const carryChanged = carry.toString() !== view.carry;
  const potted = new Set<string>();
  for (const id of ids) {
    const cr = chain.rounds.get(id) as ChainRound;
    const next = liveRoundFromChain(cr, now);
    const mine = view.rounds.find((x) => x.roundId === id);
    if (!mine || mine.status !== next.status || mine.resultMask !== next.resultMask) {
      // Skip old closed rounds the room never showed.
      if (!mine && !isLive(next) && cr.id < chain.pool.lastClosed) continue;
      drafts.push({ t: "round", round: next });
    } else if (
      mine.tickets !== next.tickets ||
      mine.pickCounts.some((n, i) => n !== next.pickCounts[i])
    ) {
      drafts.push({ t: "crowd", roundId: id, tickets: next.tickets, pickCounts: next.pickCounts });
    }
    // The pot message also carries the carry, so a new round gets one too.
    if (isLive(next) && (!mine || mine.stakes !== next.stakes || carryChanged)) {
      drafts.push(potDraft(view, id, carry, cr.stakes));
      potted.add(id);
    }
  }
  if (carryChanged) {
    for (const r of view.rounds.filter(isLive)) {
      if (!potted.has(r.roundId)) drafts.push(potDraft(view, r.roundId, carry, BigInt(r.stakes)));
    }
  }
  return drafts;
}

/** Pending tickets older than `ttlMs`: they never reached the chain (or the indexer missed them). */
export function expiredPendingDrafts(view: VaultView, now: number, ttlMs: number): Draft[] {
  return view.tickets
    .filter((t) => t.status === "pending" && now - t.at >= ttlMs)
    .map((t) => ({ t: "ticket", ticket: { ...t, status: "dropped" } }) as Draft);
}

/** When the next pending ticket expires, or null. */
export function nextPendingExpiry(view: VaultView, ttlMs: number): number | null {
  const ats = view.tickets.filter((t) => t.status === "pending").map((t) => t.at + ttlMs);
  return ats.length ? Math.min(...ats) : null;
}

/**
 * Fixed-window counter per key (an IP). In memory only: a Worker isolate or an awake room.
 * Not exact across isolates, but it costs no storage and stops one client looping.
 */
export class WindowCounter {
  private readonly hits = new Map<string, { w: number; n: number }>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** Counts one hit; false once `key` is over `max` in the current window. */
  hit(key: string, now: number): boolean {
    let e = this.hits.get(key);
    if (!e || now - e.w >= this.windowMs) {
      if (this.hits.size >= 5_000) this.hits.clear();
      e = { w: now, n: 0 };
      this.hits.set(key, e);
    }
    e.n += 1;
    return e.n <= this.max;
  }
}

/**
 * Browsers always send Origin on a WebSocket upgrade, so a foreign one means another site's page
 * is opening sockets with its visitors' browsers. Allowed: the API's own origin, localhost and
 * 127.0.0.1 on any port (dev), and the comma list in REALTIME_ORIGINS. No Origin at all is a
 * non-browser client, which can send any Origin it likes anyway; the per-IP limit covers those.
 */
export function originAllowed(origin: string | null, requestUrl: string, extra = ""): boolean {
  if (!origin) return true;
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    return false;
  }
  if (o.host === new URL(requestUrl).host) return true;
  if (o.hostname === "localhost" || o.hostname === "127.0.0.1") return true;
  return extra
    .split(",")
    .map((x) => x.trim().replace(/\/$/, ""))
    .filter(Boolean)
    .includes(o.origin);
}
