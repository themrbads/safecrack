// One pass of the crank: read the world, plan, then (depending on the mode) record or act.
//   shadow  records what the planner wants in crank_shadow_log. Nothing is signed or sent.
//   live    starts a RoundLifecycle Workflow per open oracle round, opens rounds itself, and acts as the
//           backstop: anything the planner still wants after BACKSTOP_SECS (a Workflow that is late or
//           stuck) it does itself. Both paths use performAction, which re-reads chain first.
import {
  type Action,
  actionKey,
  type CrankConfig,
  DEFAULT_CRANK_CONFIG,
  nextDueAt,
  plan,
  type Snapshot,
} from "@safecrack/shared/crank-plan";
import type { ChainPort } from "./chain/ports";
import type { KeyPairSigner } from "@solana/kit";
import type { PoolConfig } from "./deployment";
import type { CrankMode, LifecycleParams } from "./env";
import { type ExecDeps, makeGuard, performAction } from "./exec";
import { log } from "./log";
import { loadSnapshot } from "./snapshot";
import { getStates, recentlyTried, recordShadow, setState } from "./store";
import { OtherCrankActive } from "./chain/errors";

/** How long the planner may want an action before the loop does it itself (the Workflow had its chance). */
export const BACKSTOP_SECS = 40;
/** The longest the loop sleeps when nothing is due: new tickets and mode changes are found by then. */
export const HEARTBEAT_SECS = 300;
/** Sends per pass: a Worker may make 50 subrequests, a send costs about 6. */
const MAX_SENDS_PER_TICK = 4;
const MAX_STARTS_PER_TICK = 8;
const SWEEP_EVERY_SECS = 1800;
const SWEEP_ROUNDS = 3;

export interface TickDeps {
  mode: CrankMode;
  db: D1Database;
  chain: ChainPort;
  pools: readonly PoolConfig[];
  opsAddress: string;
  mint: string;
  signer: KeyPairSigner | null;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Starts the Workflow for a round. Resolves "exists" when it was already started. */
  startLifecycle: (p: LifecycleParams) => Promise<"created" | "exists">;
  epoch: number;
  cfg?: CrankConfig;
  /** The newest chain slot an earlier pass saw: an older answer (a lagging RPC node) is not trusted. */
  minSlot?: number;
}

export interface TickResult {
  mode: CrankMode;
  planned: number;
  sent: number;
  skipped: number;
  waiting: number;
  failed: number;
  started: number;
  /** Unix seconds: when the loop should look again. */
  nextWakeAt: number;
  notes: string[];
  stopped?: string;
  /** Slot of the chain read, for the next pass's `minSlot`. */
  slot: number;
}

/** Oracle rounds in a Workflow's care: price recording and closing. */
const handledByWorkflow = (a: Action, snap: Snapshot): boolean =>
  (a.type === "record_price" || a.type === "settle" || a.type === "void_round") &&
  snap.pools.some((p) => p.address === a.pool && p.kind === "oracle");

async function sweepUnpaid(d: TickDeps, snap: Snapshot, now: number): Promise<void> {
  const last = (await getStates(d.db)).last_sweep?.value as number | undefined;
  if (last !== undefined && now - last < SWEEP_EVERY_SECS) return;
  await setState(d.db, "last_sweep", now, now);
  const pools = d.pools.map((p) => p.address);
  const marks = pools.map((_, i) => `?${i + 3}`).join(",");
  const { results } = await d.db
    .prepare(
      `SELECT address, pool, round_id AS roundId FROM rounds
       WHERE state IN (1, 2) AND tickets > 0 AND closed_at >= ?1 AND pool IN (${marks})
       ORDER BY closed_at DESC LIMIT ?2`,
    )
    .bind(now - 3 * 86_400, SWEEP_ROUNDS, ...pools)
    .all<{ address: string; pool: string; roundId: number }>();
  for (const r of results) {
    if (snap.unpaid.some((u) => u.round === r.address)) continue;
    const tickets = await d.chain.ticketAddresses(r.address);
    if (tickets.length > 0)
      snap.unpaid.push({ pool: r.pool, round: r.address, roundId: r.roundId, tickets });
  }
}

export async function runTick(d: TickDeps): Promise<TickResult> {
  const now = d.now();
  const cfg = d.cfg ?? DEFAULT_CRANK_CONFIG;
  const res: TickResult = {
    mode: d.mode,
    planned: 0,
    sent: 0,
    skipped: 0,
    waiting: 0,
    failed: 0,
    started: 0,
    nextWakeAt: now + HEARTBEAT_SECS,
    notes: [],
    slot: d.minSlot ?? 0,
  };
  if (d.mode === "off") return res;

  const loaded = await loadSnapshot({
    db: d.db,
    chain: d.chain,
    pools: d.pools,
    opsAddress: d.opsAddress,
  });
  const snap = loaded.snapshot;
  if (d.minSlot !== undefined && loaded.slot < d.minSlot) {
    // A node that is behind says rounds are still open or prices missing: acting on it would resend work.
    res.notes.push(`stale read (slot ${loaded.slot} < ${d.minSlot}), nothing done`);
    res.nextWakeAt = now + 5;
    return res;
  }
  res.slot = loaded.slot;
  if (d.mode === "live") {
    try {
      await sweepUnpaid(d, snap, now);
    } catch (e) {
      res.notes.push(`sweep failed: ${(e as Error).name}`);
    }
  }
  const p = plan(snap, now, cfg);
  res.notes.push(...loaded.notes, ...p.notes);
  res.planned = p.actions.length;
  const firstPlanned = await recordShadow(d.db, p.actions.slice(0, 40), now);

  let backlog = false;
  if (d.mode === "live") {
    const exec: ExecDeps = {
      db: d.db,
      chain: d.chain,
      signer: d.signer,
      pools: d.pools,
      opsAddress: d.opsAddress,
      mint: d.mint,
      source: "loop",
      epoch: d.epoch,
      now: d.now,
      sleep: d.sleep,
      guard: makeGuard(d.chain, d.db, d.opsAddress, d.now),
    };
    // Workflows first: a round that is open gets its own lifecycle (idempotent by id).
    for (const r of snap.openRounds) {
      if (res.started >= MAX_STARTS_PER_TICK) break;
      const pool = snap.pools.find((x) => x.address === r.pool);
      if (!pool || pool.kind !== "oracle") continue;
      try {
        if (
          (await d.startLifecycle({ pool: r.pool, round: r.address, roundId: r.id })) === "created"
        )
          res.started++;
      } catch (e) {
        res.notes.push(`could not start lifecycle for round ${r.id}: ${(e as Error).name}`);
      }
    }
    for (const a of p.actions) {
      const key = actionKey(a);
      const age = now - (firstPlanned.get(key) ?? now);
      const mine = a.type === "open_round" || !handledByWorkflow(a, snap);
      if (!mine && age < BACKSTOP_SECS) continue;
      // Claims by a Workflow are the same transactions: wait for the backstop age for those too.
      if (a.type === "claim" && age < BACKSTOP_SECS) {
        backlog = true;
        continue;
      }
      if (res.sent >= MAX_SENDS_PER_TICK) {
        backlog = true;
        continue;
      }
      if (await recentlyTried(d.db, key, now - 60)) continue;
      try {
        const out = await performAction(exec, a);
        if (out.status === "confirmed") res.sent++;
        else if (out.status === "skipped") res.skipped++;
        else if (out.status === "waiting") {
          res.waiting++;
          backlog = true;
        } else {
          res.failed++;
          backlog = true;
          if (out.fatal) {
            res.stopped = out.code;
            break;
          }
        }
      } catch (e) {
        if (e instanceof OtherCrankActive) {
          res.stopped = "other_writer_active";
          break;
        }
        throw e;
      }
    }
  }

  const due = nextDueAt(snap, now);
  let wake = Math.min(due ?? Number.POSITIVE_INFINITY, now + HEARTBEAT_SECS);
  if (backlog) wake = Math.min(wake, now + 15);
  if (res.stopped) wake = now + 60; // a stopped pass retries slowly, no retry storm
  res.nextWakeAt = Math.max(now + 1, Math.ceil(wake));

  await setState(
    d.db,
    "last_tick",
    {
      at: now,
      mode: d.mode,
      planned: res.planned,
      sent: res.sent,
      failed: res.failed,
      stopped: res.stopped ?? null,
      opsSol: snap.opsSol,
      slot: loaded.slot,
      rpc: d.chain.stats(),
    },
    now,
  );
  log("info", "tick", {
    mode: d.mode,
    planned: res.planned,
    sent: res.sent,
    skipped: res.skipped,
    failed: res.failed,
    started: res.started,
    stopped: res.stopped,
  });
  return res;
}
