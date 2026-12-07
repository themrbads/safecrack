// The loop: one Durable Object, one alarm. Each alarm is one pass (tick.ts); the next alarm is set from
// what the pass found (the next time anything is due, never longer than the heartbeat). Rules:
//   - the alarm handler catches everything and ALWAYS arms the next alarm (Cloudflare retries a thrown
//     alarm only six times, then the loop would be silent);
//   - a cron trigger calls ensureAlarm() every minute as the dead-man switch;
//   - a D1 lease makes sure two loops never act at once (the DO is one object, but a rename, a second
//     environment bound to the same database, or a bug must not double-send).
import { DurableObject } from "cloudflare:workers";
import { backoffMs } from "@safecrack/shared/rpc-failover";
import { CronBudget, isSubrequestLimit } from "../../platform/src/lib/cron-budget";
import { MINT, OPS_ADDRESS, POOLS } from "./deployment";
import { type Env, resolveMode } from "./env";
import { log } from "./log";
import { chainFor, realSleep, startLifecycle } from "./runtime";
import { acquireLease, releaseLease, setState } from "./store";
import { HEARTBEAT_SECS, runTick, type TickDeps, type TickResult } from "./tick";
import type { ChainPort } from "./chain/ports";
import { ConfigError } from "./chain/errors";
import { opsSigner } from "./chain/tx";

/** Lives a little longer than the longest sleep, so a healthy loop never loses it between alarms. */
export const LEASE_TTL_SECS = HEARTBEAT_SECS + 100;
/** With both flags off the loop still wakes now and then so a flag flip is noticed (the cron also helps). */
const OFF_RECHECK_SECS = 600;

export interface PassDeps {
  env: Env;
  holder: string;
  now: () => number;
  /** Gets the budget's `fetch`, so every RPC call is counted against the 50 a pass may make. */
  chain: (fetchFn?: typeof fetch) => ChainPort;
  sleep?: (ms: number) => Promise<void>;
  minSlot?: number;
  failures: number;
  /** The ops wallet the key must belong to (tests pass their own). */
  opsAddress?: string;
}

export interface PassResult {
  nextAlarmAt: number;
  failures: number;
  slot?: number;
  tick?: TickResult;
}

/** One pass with all its guards. Never throws. */
export async function loopPass(p: PassDeps): Promise<PassResult> {
  const { env } = p;
  const now = p.now();
  const { mode, reason } = resolveMode(env);
  if (mode === "off") {
    log("info", "crank off", { reason });
    return { nextAlarmAt: now + OFF_RECHECK_SECS, failures: 0 };
  }
  // Free plan: 50 subrequests and 50 D1 queries per invocation. The budget throws before a call
  // would go over, so the pass stops cleanly instead of failing half way through a send.
  const budget = new CronBudget();
  const db = budget.d1.bind(env.DB);
  try {
    const lease = await acquireLease(db, p.holder, now, LEASE_TTL_SECS);
    if (!lease.ok) {
      log("info", "another loop holds the lease", { epoch: lease.epoch });
      return { nextAlarmAt: now + 60, failures: p.failures };
    }
    const ops = p.opsAddress ?? OPS_ADDRESS;
    const signer = mode === "live" ? await opsSigner(env.OPS_KEY) : null;
    // A key for some other wallet must never sign: it would pay fees from the wrong place and the
    // single-writer guard watches the ops address.
    if (signer && signer.address !== ops) throw new ConfigError("OPS_KEY is not the ops wallet");
    const deps: TickDeps = {
      mode,
      db,
      chain: p.chain(budget.fetch),
      pools: POOLS,
      opsAddress: ops,
      mint: MINT,
      signer,
      now: p.now,
      sleep: p.sleep ?? realSleep,
      startLifecycle: (params) => startLifecycle(env, params),
      epoch: lease.epoch,
      minSlot: p.minSlot,
    };
    const tick = await runTick(deps);
    return { nextAlarmAt: tick.nextWakeAt, failures: 0, slot: tick.slot, tick };
  } catch (e) {
    if (isSubrequestLimit(e)) {
      // Not a fault: the pass used its allowance. The next alarm picks up what is left.
      log("warn", "pass used its subrequest budget", { name: (e as Error)?.name });
      return { nextAlarmAt: now + 15, failures: p.failures };
    }
    const failures = p.failures + 1;
    const wait = Math.ceil(backoffMs(failures - 1) / 1000);
    log("error", "pass failed, loop stays armed", {
      name: (e as Error)?.name,
      failures,
      retryInSecs: wait,
    });
    try {
      await setState(
        env.DB,
        "last_error",
        { at: now, name: (e as Error)?.name ?? "Error", failures },
        now,
      );
    } catch {
      // D1 may be what failed; the log line above is enough
    }
    return { nextAlarmAt: now + Math.max(5, wait), failures };
  }
}

export class CrankLoop extends DurableObject<Env> {
  /** Arms the alarm if none is set. Called by the cron every minute and by /status's owner. */
  async ensureAlarm(): Promise<{ armedAt: number | null; created: boolean }> {
    const existing = await this.ctx.storage.getAlarm();
    if (existing !== null) return { armedAt: existing, created: false };
    const at = Date.now() + 1_000;
    await this.ctx.storage.setAlarm(at);
    return { armedAt: at, created: true };
  }

  async alarm(): Promise<void> {
    let next = Date.now() + 60_000;
    try {
      let holder = await this.ctx.storage.get<string>("holder");
      if (!holder) {
        holder = crypto.randomUUID();
        await this.ctx.storage.put("holder", holder);
      }
      const failures = (await this.ctx.storage.get<number>("failures")) ?? 0;
      const minSlot = await this.ctx.storage.get<number>("slot");
      const out = await loopPass({
        env: this.env,
        holder,
        now: () => Math.floor(Date.now() / 1000),
        chain: (fetchFn) => chainFor(this.env, fetchFn),
        failures,
        minSlot,
      });
      next = out.nextAlarmAt * 1000;
      await this.ctx.storage.put("failures", out.failures);
      if (out.slot !== undefined && out.slot > (minSlot ?? 0))
        await this.ctx.storage.put("slot", out.slot);
    } catch (e) {
      log("error", "alarm failed", { name: (e as Error)?.name });
    } finally {
      await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1_000));
    }
  }

  /** Hand the lease back (for a planned switch): the next loop need not wait for the TTL. */
  async release(): Promise<void> {
    const holder = await this.ctx.storage.get<string>("holder");
    if (holder) await releaseLease(this.env.DB, holder);
    await this.ctx.storage.deleteAlarm();
  }
}
