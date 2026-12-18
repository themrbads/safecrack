// The crank's brain, as pure code (ADR 0022). Given what the chain looks like right now, say what to
// do. It reproduces ops/crank.mjs (`tickPool`, `openDueRounds`, `payTickets`) and the gates in
// ops/mode-schedule.mjs, and it is the only place that decides: shadow mode records its answer,
// live mode sends it. No I/O, no clock (`now` is a parameter), no randomness.
//
// Numbers are plain numbers: unix seconds, round ids and USDC micro-units are far below 2^53.
// `null` stands for the program's NONE (u64 max) in `lastOpened` and `lastClosed`.
import { type ModeSchedule, roundAllowed } from "./modes";

// ---- Gates (port of ops/mode-schedule.mjs; crank-plan.test.ts checks they agree) ----------------

/** Same number as `MAX_LIVE_POOLS` in modes.ts and ops/mode-schedule.mjs. */
export const CRANK_MAX_LIVE_POOLS = 3;
/** Round accounts are never closed, so each opened round costs its rent for good (ADR 0012 F). */
export const ROUND_RENT_SOL = 0.0031;
/** Below this the crank opens no mode rounds: the classic game comes first. */
export const MIN_OPS_SOL = 2;
export const IDLE_GAP_SECS = 2 * 3600;
export const FUNDED_GAP_SECS = 3600;
/** Rounds looked at for "did anyone play lately". */
export const ACTIVITY_LOOKBACK = 4;
/** A price may still be recorded this long after the program's own window (old crank: `window + 30`). */
export const PRICE_GRACE_SECS = 30;
/** How far ahead of its lock a round is opened, in rounds. */
export const OPEN_AHEAD_ROUNDS = 2;

/** May the crank open the round that locks at `lockTs`? Played pools open every round; idle ones are spaced. */
export function mayOpenRound(x: {
  lockTs: number;
  lastLockTs: number | null;
  recentTickets: number;
  carry: number;
}): boolean {
  if (x.recentTickets > 0 || x.lastLockTs == null) return true;
  const gap = x.carry > 0 ? FUNDED_GAP_SECS : IDLE_GAP_SECS;
  return x.lockTs - x.lastLockTs >= gap;
}

/** MIN_OPS_SOL from the environment: a positive number, else `fallback`. "", "0", "2 SOL" never switch the floor off. */
export function parseMinOpsSol(
  raw: string | null | undefined,
  fallback = MIN_OPS_SOL,
  warn: (m: string) => void = () => {},
): number {
  if (raw == null) return fallback;
  const n = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(n) || n <= 0) {
    warn(`MIN_OPS_SOL="${raw}" is not a positive number, using ${fallback}`);
    return fallback;
  }
  return n;
}

/** A mode pool entry of deployments/devnet.json (`modePools`). */
export interface ModePoolEntry {
  address: string;
  vault: string;
  poolId: number;
  mode: string;
  status: "draft" | "live" | "ended";
  startsAt?: number | null;
  endsAt?: number | null;
  schedule?: ModeSchedule | { type: "always" } | null;
  retired?: boolean;
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const okPoint = (x: unknown): boolean => {
  const p = x as { day?: unknown; time?: unknown } | null;
  return (
    !!p &&
    Number.isInteger(p.day) &&
    (p.day as number) >= 0 &&
    (p.day as number) <= 6 &&
    typeof p.time === "string" &&
    TIME.test(p.time)
  );
};
const okTs = (t: unknown) => t == null || (Number.isInteger(t) && (t as number) >= 0);

/** Why a schedule can't be used by `roundAllowed`, or null. No schedule means always open. */
export function badSchedule(schedule: unknown): string | null {
  const s = schedule as { type?: string; windows?: unknown } | null | undefined;
  if (s == null || s.type === "always") return null;
  if (s.type !== "weekly") return `schedule type "${s.type}" is not always or weekly`;
  if (!Array.isArray(s.windows) || s.windows.length === 0) return "weekly schedule has no windows";
  const ok = s.windows.every(
    (w: { from?: unknown; to?: unknown } | null) => !!w && okPoint(w.from) && okPoint(w.to),
  );
  return ok ? null : "a weekly window needs from and to as { day 0-6, time HH:MM }";
}

/** Why a `modePools` entry can't be used, or null when it is fine. */
export function badModePool(p: unknown): string | null {
  const e = p as Partial<ModePoolEntry> | null;
  if (!e || typeof e !== "object") return "not an object";
  if (typeof e.address !== "string" || !BASE58.test(e.address))
    return "address is not a base58 key";
  if (typeof e.vault !== "string" || !BASE58.test(e.vault)) return "vault is not a base58 key";
  if (!Number.isInteger(e.poolId) || (e.poolId as number) < 0)
    return "poolId is not a whole number";
  if (typeof e.mode !== "string" || !e.mode) return "mode is missing";
  if (!["draft", "live", "ended"].includes(e.status as string))
    return `status "${e.status}" is not draft, live or ended`;
  if (!okTs(e.startsAt) || !okTs(e.endsAt))
    return "startsAt and endsAt must be unix seconds or null";
  if (e.startsAt != null && e.endsAt != null && e.endsAt <= e.startsAt)
    return "endsAt is not after startsAt";
  return badSchedule(e.schedule);
}

/** Mode pools the crank should drive: valid, not draft, not retired. A bad entry is warned about and skipped, never a crash. */
export function modePoolsOf(
  deployment: {
    cryptoPool?: { address?: string };
    sportsPool?: { address?: string };
    modePools?: unknown;
  } | null,
  warn: (m: string) => void = () => {},
): ModePoolEntry[] {
  const seen = new Set<string>(
    [deployment?.cryptoPool?.address, deployment?.sportsPool?.address].filter(
      (a): a is string => !!a,
    ),
  );
  const out: ModePoolEntry[] = [];
  const list = Array.isArray(deployment?.modePools) ? (deployment?.modePools as unknown[]) : [];
  for (const [i, raw] of list.entries()) {
    const why =
      badModePool(raw) ??
      (seen.has((raw as ModePoolEntry).address) ? "address is listed twice" : null);
    if (why) {
      warn(`modePools[${i}] skipped: ${why}`);
      continue;
    }
    const p = raw as ModePoolEntry;
    seen.add(p.address);
    if (p.status !== "draft" && !p.retired) out.push(p);
  }
  return out;
}

/**
 * Which mode pools may open new rounds. "ended" in devnet.json or the registry stops one, and a
 * registry "draft" does too (the admin took it back). At most `max` of the rest may open. `registry`
 * is pool address -> status, or null when it could not be read (devnet.json alone decides).
 */
export function openablePools(
  modes: readonly ModePoolEntry[],
  registry: ReadonlyMap<string, string> | null,
  max = CRANK_MAX_LIVE_POOLS,
  warn: (m: string) => void = () => {},
): Set<string> {
  const open = new Set<string>();
  for (const p of modes) {
    const r = registry?.get(p.address);
    if (p.status === "ended" || r === "ended" || r === "draft") continue;
    if (open.size >= max) {
      warn(`${p.mode} pool ${p.poolId} not opened: already ${max} live mode pools`);
      continue;
    }
    open.add(p.address);
  }
  return open;
}

// ---- Snapshot: what the loader read from chain ------------------------------------------------

export interface PoolSnap {
  address: string;
  /** For logs and the status page only. */
  name: string;
  kind: "oracle" | "manual";
  /** Old pools only finish the rounds they already opened. */
  retired: boolean;
  roundSecs: number;
  priceWindowSecs: number;
  nFeeds: number;
  firstLockTs: number;
  carry: number;
  nextRound: number;
  /** null = NONE. */
  lastOpened: number | null;
  lastClosed: number | null;
  /** Set for vault-mode pools: new rounds only inside the schedule and the gates. */
  mode?: {
    schedule: ModeSchedule;
    startsAt: number | null;
    endsAt: number | null;
  };
  /**
   * Tickets across the last few opened rounds and the lock time of the latest. The loader fills it for
   * mode pools. Missing on a mode pool with rounds means "unknown": the planner opens nothing (fail closed).
   */
  activity?: { tickets: number; lastLockTs: number | null };
}

export interface RoundSnap {
  address: string;
  pool: string;
  id: number;
  lockTs: number;
  endTs: number;
  /** 0 open, 1 settled, 2 void. */
  state: number;
  /** All `nFeeds` start prices recorded. */
  startRecorded: boolean;
  endRecorded: boolean;
  /** Manual pools: the resolver has written a result. */
  hasResult: boolean;
}

/** A finished round that still has open tickets, found by the loader. */
export interface UnpaidRound {
  pool: string;
  round: string;
  roundId: number;
  /** Ticket addresses that still exist (a claimed ticket is closed). */
  tickets: string[];
}

export interface Snapshot {
  pools: PoolSnap[];
  /** Rounds with state 0, any order. */
  openRounds: RoundSnap[];
  unpaid: UnpaidRound[];
  /** Ops wallet balance in SOL, or null if unknown (then mode pools open nothing). */
  opsSol: number | null;
  /** Mode pool addresses allowed to open (see `openablePools`). Classic pools are not listed here. */
  canOpen: ReadonlySet<string>;
}

export interface CrankConfig {
  minOpsSol: number;
  /** Tickets per claim transaction. */
  claimBatch: number;
  /** Claim transactions planned per pass, across all rounds. */
  maxPayBatches: number;
}

export const DEFAULT_CRANK_CONFIG: CrankConfig = {
  minOpsSol: MIN_OPS_SOL,
  claimBatch: 3,
  maxPayBatches: 10,
};

// ---- Actions ----------------------------------------------------------------------------------

export type Action =
  | { type: "open_round"; pool: string; roundId: number; lockTs: number }
  | { type: "record_price"; pool: string; round: string; roundId: number; phase: 0 | 1 }
  | { type: "settle"; pool: string; round: string; roundId: number }
  | { type: "void_round"; pool: string; round: string; roundId: number }
  | { type: "claim"; pool: string; round: string; roundId: number; tickets: string[] };

export type ActionType = Action["type"];

/** Stable identity of an action, for the shadow log and `crank_runs` dedupe. Claims key on their first ticket. */
export function actionKey(a: Action): string {
  switch (a.type) {
    case "open_round":
      return `open_round:${a.pool}:${a.roundId}`;
    case "record_price":
      return `record_price:${a.round}:${a.phase}`;
    case "settle":
    case "void_round":
      return `${a.type}:${a.round}`;
    case "claim":
      return `claim:${a.round}:${a.tickets[0] ?? ""}`;
  }
}

export interface Plan {
  actions: Action[];
  /** Why something that looked possible was left out (low balance, unknown activity, pool cap). For logs. */
  notes: string[];
}

const lockOf = (p: PoolSnap, id: number) => p.firstLockTs + id * p.roundSecs;

/** The first round id the old crank would consider opening at `now`. */
function firstCandidateId(p: PoolSnap, now: number): number {
  const id = now < p.firstLockTs ? 0 : Math.floor((now - p.firstLockTs) / p.roundSecs) + 1;
  return Math.max(id, p.nextRound);
}

function planOpens(p: PoolSnap, snap: Snapshot, now: number, cfg: CrankConfig, plan: Plan): void {
  if (p.kind !== "oracle" || p.retired || p.roundSecs <= 0) return;
  const mode = p.mode;
  const canOpen =
    !mode || (snap.canOpen.has(p.address) && snap.opsSol !== null && snap.opsSol >= cfg.minOpsSol);
  let activity = p.activity ? { ...p.activity } : null;
  if (mode && !canOpen) {
    plan.notes.push(
      `${p.name}: not allowed to open (pool cap, ended, or ops balance under the floor)`,
    );
    return;
  }
  if (mode && p.lastOpened !== null && !activity) {
    plan.notes.push(`${p.name}: activity unknown, no round opened`);
    return;
  }
  for (
    let id = firstCandidateId(p, now);
    lockOf(p, id) - now <= OPEN_AHEAD_ROUNDS * p.roundSecs;
    id++
  ) {
    const lockTs = lockOf(p, id);
    if (mode) {
      // Round accounts are never closed: open only what the schedule allows, the ops balance can
      // afford, and someone is likely to use.
      if (!roundAllowed(mode.schedule, mode.startsAt, mode.endsAt, lockTs)) continue;
      activity ??= { tickets: 0, lastLockTs: null };
      if (
        !mayOpenRound({
          lockTs,
          lastLockTs: activity.lastLockTs,
          recentTickets: activity.tickets,
          carry: p.carry,
        })
      )
        continue;
      activity.lastLockTs = lockTs; // the next id in this pass is spaced from this one
    }
    plan.actions.push({ type: "open_round", pool: p.address, roundId: id, lockTs });
  }
}

function planRounds(p: PoolSnap, rounds: RoundSnap[], now: number, plan: Plan): void {
  const oracle = p.kind === "oracle";
  const window = p.priceWindowSecs;
  const ordered = [...rounds].sort((a, b) => a.id - b.id);
  for (const [i, r] of ordered.entries()) {
    if (oracle) {
      if (now >= r.lockTs && !r.startRecorded && now <= r.lockTs + window + PRICE_GRACE_SECS)
        plan.actions.push({
          type: "record_price",
          pool: p.address,
          round: r.address,
          roundId: r.id,
          phase: 0,
        });
      if (now >= r.endTs && !r.endRecorded && now <= r.endTs + window + PRICE_GRACE_SECS)
        plan.actions.push({
          type: "record_price",
          pool: p.address,
          round: r.address,
          roundId: r.id,
          phase: 1,
        });
    }
    if (i !== 0 || now < r.endTs) continue; // only the oldest round can close
    const ready = oracle ? r.startRecorded && r.endRecorded : r.hasResult;
    // A recorded price comes from this same pass at the earliest, so `ready` needs it on chain already.
    const missed = oracle
      ? (!r.startRecorded && now > r.lockTs + window) || (!r.endRecorded && now > r.endTs + window)
      : false; // manual rounds are voided by the resolver or after the grace period
    if (ready)
      plan.actions.push({ type: "settle", pool: p.address, round: r.address, roundId: r.id });
    else if (missed)
      plan.actions.push({ type: "void_round", pool: p.address, round: r.address, roundId: r.id });
  }
}

/** Split a round's open tickets into claim transactions of `batch` tickets. */
export function claimBatches(tickets: readonly string[], batch: number): string[][] {
  const size = Math.max(1, Math.floor(batch));
  const out: string[][] = [];
  for (let i = 0; i < tickets.length; i += size) out.push(tickets.slice(i, i + size));
  return out;
}

/** What to do right now. Order: per pool, opens, then prices and closing, then claims. */
export function plan(snap: Snapshot, now: number, cfg: CrankConfig = DEFAULT_CRANK_CONFIG): Plan {
  const out: Plan = { actions: [], notes: [] };
  for (const p of snap.pools) {
    planOpens(p, snap, now, cfg, out);
    planRounds(
      p,
      snap.openRounds.filter((r) => r.pool === p.address && r.state === 0),
      now,
      out,
    );
  }
  let batches = 0;
  for (const u of snap.unpaid) {
    for (const tickets of claimBatches(u.tickets, cfg.claimBatch)) {
      if (batches >= cfg.maxPayBatches) return out;
      out.actions.push({
        type: "claim",
        pool: u.pool,
        round: u.round,
        roundId: u.roundId,
        tickets,
      });
      batches++;
    }
  }
  return out;
}

export const planActions = (snap: Snapshot, now: number, cfg?: CrankConfig): Action[] =>
  plan(snap, now, cfg).actions;

/**
 * The next time (unix seconds, strictly after `now`) at which waiting alone could make the plan
 * non-empty, or null if nothing is scheduled. The loop sleeps until then (never past its heartbeat).
 * Unpaid tickets are due now: the caller handles them by re-planning.
 */
export function nextDueAt(snap: Snapshot, now: number): number | null {
  let best: number | null = null;
  const consider = (t: number) => {
    if (t > now && (best === null || t < best)) best = t;
  };
  for (const p of snap.pools) {
    if (p.kind === "oracle" && !p.retired && p.roundSecs > 0) {
      // The first id whose open time (lock minus the look-ahead) is still in the future.
      let id = firstCandidateId(p, now);
      while (lockOf(p, id) - now <= OPEN_AHEAD_ROUNDS * p.roundSecs) id++;
      consider(lockOf(p, id) - OPEN_AHEAD_ROUNDS * p.roundSecs);
    }
    for (const r of snap.openRounds) {
      if (r.pool !== p.address || r.state !== 0) continue;
      if (p.kind === "oracle") {
        if (!r.startRecorded) {
          consider(r.lockTs);
          consider(r.lockTs + p.priceWindowSecs + 1); // after this a missing start price means void
        }
        if (!r.endRecorded) {
          consider(r.endTs);
          consider(r.endTs + p.priceWindowSecs + 1);
        }
      }
      consider(r.endTs); // settle, void or manual resolution can start here
    }
  }
  return best;
}
