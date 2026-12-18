// RoundLifecycle: one Workflow instance per round, id `${pool}_${roundId}` (ADR 0022). It sleeps until
// the lock, records the start price, sleeps until the end, records the end price, settles (or voids when
// the price never became valid) and then pays the tickets. Every step is an idempotent performAction
// that reads chain first, so a replay, a retry or the loop's backstop doing the same thing is harmless.
//
// Replay rule: code between steps runs again on every resume, so anything that depends on the clock
// is decided inside a step (its result is stored) and never between steps.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { decodePool, decodeRound } from "@safecrack/shared/accounts";
import { claimBatches, DEFAULT_CRANK_CONFIG, PRICE_GRACE_SECS } from "@safecrack/shared/crank-plan";
import { OtherCrankActive } from "./chain/errors";
import type { Env, LifecycleParams } from "./env";
import { type ExecDeps, type Outcome, performAction } from "./exec";
import { log } from "./log";
import { execDepsFor } from "./runtime";

const RETRY = {
  retries: { limit: 5, delay: "10 seconds", backoff: "exponential" },
  timeout: "3 minutes",
} as const;
/** Pause between price attempts while the oracle has no valid price yet. */
const PRICE_POLL = "6 seconds";
const PRICE_ATTEMPTS = 30;
const CLOSE_ATTEMPTS = 40;
/** A pause after this many claim steps keeps one instance from hammering the RPC. */
const PAUSE_EVERY = 8;

interface Timing {
  state: number;
  lockTs: number;
  endTs: number;
  window: number;
  oracle: boolean;
  nFeeds: number;
}

/** Pick the outcome apart: success and "already done" continue, the rest raise for the step policy. */
function settleOutcome(o: Outcome): Outcome {
  if (o.status === "failed") {
    if (o.fatal) throw new NonRetryableError(`crank stopped: ${o.code}`);
    throw new Error(`action failed: ${o.code}`);
  }
  return o;
}

async function guarded(run: () => Promise<Outcome>): Promise<Outcome> {
  try {
    return settleOutcome(await run());
  } catch (e) {
    // Another writer is active: retry later with the step's backoff, never send in the meantime.
    if (e instanceof OtherCrankActive) throw new Error("other crank active");
    throw e;
  }
}

/**
 * The lifecycle as a function of `step` and `deps`, so tests drive it with a fake step.
 * `nowMs` is read only inside steps.
 */
export async function runLifecycle(
  step: WorkflowStep,
  p: LifecycleParams,
  deps: ExecDeps,
  nowMs: () => number = Date.now,
): Promise<{ closed: "settled" | "void" | "already" | "unknown"; claimed: number }> {
  const t = await step.do("load", RETRY, async (): Promise<Timing | null> => {
    const { items } = await deps.chain.accounts([p.pool, p.round]);
    if (!items[0] || !items[1]) return null;
    const pool = decodePool(items[0].data);
    const round = decodeRound(items[1].data);
    return {
      state: round.state,
      lockTs: Number(round.lockTs),
      endTs: Number(round.endTs),
      window: pool.priceWindowSecs,
      oracle: pool.kind === 0,
      nFeeds: pool.nFeeds,
    };
  });
  if (!t) return { closed: "unknown", claimed: 0 };

  let closed: "settled" | "void" | "already" = "already";
  if (t.state === 0) {
    if (t.oracle) {
      for (const phase of [0, 1] as const) {
        const at = phase === 0 ? t.lockTs : t.endTs;
        // sleepUntil throws for a date in the past, so only sleep when it is still ahead (checked in a step).
        const wait = await step.do(`wait-${phase}`, async () => (at * 1000 > nowMs() ? at : 0));
        if (wait) await step.sleepUntil(`until-${phase}`, wait * 1000);
        for (let attempt = 0; attempt < PRICE_ATTEMPTS; attempt++) {
          const r = await step.do(`price-${phase}-${attempt}`, RETRY, async () => {
            const out = await guarded(() =>
              performAction(deps, {
                type: "record_price",
                pool: p.pool,
                round: p.round,
                roundId: p.roundId,
                phase,
              }),
            );
            // Past the window (plus grace) the price can no longer be recorded: stop asking, the close step voids.
            const over = deps.now() > at + t.window + PRICE_GRACE_SECS;
            return { status: out.status, over };
          });
          if (r.status === "confirmed" || r.status === "skipped" || r.over) break;
          await step.sleep(`price-${phase}-pause-${attempt}`, PRICE_POLL);
        }
      }
    }
    for (let attempt = 0; attempt < CLOSE_ATTEMPTS; attempt++) {
      const c = await step.do(`close-${attempt}`, RETRY, async () => {
        const { items } = await deps.chain.accounts([p.pool, p.round]);
        if (!items[0] || !items[1]) return { done: true as const, kind: "already" as const };
        const pool = decodePool(items[0].data);
        const round = decodeRound(items[1].data);
        if (round.state !== 0) return { done: true as const, kind: "already" as const };
        const start = round.start.slice(0, pool.nFeeds).every((x) => x.publishTs !== 0n);
        const end = round.end.slice(0, pool.nFeeds).every((x) => x.publishTs !== 0n);
        const ready = pool.kind === 0 ? start && end : round.hasResult;
        const now = deps.now();
        const missed =
          pool.kind === 0 &&
          ((!start && now > Number(round.lockTs) + pool.priceWindowSecs) ||
            (!end && now > Number(round.endTs) + pool.priceWindowSecs));
        if (!ready && !missed) return { done: false as const };
        const type = ready ? "settle" : "void_round";
        const out = await guarded(() =>
          performAction(deps, { type, pool: p.pool, round: p.round, roundId: p.roundId }),
        );
        // `waiting` = an older round is still open (PreviousRoundOpen) or the price is not valid yet.
        if (out.status === "waiting") return { done: false as const };
        return { done: true as const, kind: ready ? ("settled" as const) : ("void" as const) };
      });
      if (c.done) {
        closed = c.kind;
        break;
      }
      await step.sleep(`close-pause-${attempt}`, "10 seconds");
    }
  }

  // Pay: every ticket of the round, a few per transaction. A claimed ticket is closed on chain, so
  // re-running this lists only what is left.
  const tickets = await step.do("list-tickets", RETRY, () => deps.chain.ticketAddresses(p.round));
  const batches = claimBatches(tickets, DEFAULT_CRANK_CONFIG.claimBatch);
  let claimed = 0;
  for (const [i, batch] of batches.entries()) {
    const out = await step.do(`claim-${i}`, RETRY, () =>
      guarded(() =>
        performAction(deps, {
          type: "claim",
          pool: p.pool,
          round: p.round,
          roundId: p.roundId,
          tickets: batch,
        }),
      ),
    );
    if (out.status === "confirmed") claimed += batch.length;
    if ((i + 1) % PAUSE_EVERY === 0) await step.sleep(`claim-pause-${i}`, "2 seconds");
  }
  return { closed, claimed };
}

export class RoundLifecycle extends WorkflowEntrypoint<Env, LifecycleParams> {
  async run(event: WorkflowEvent<LifecycleParams>, step: WorkflowStep) {
    const deps = await execDepsFor(this.env, "workflow");
    const result = await runLifecycle(step, event.payload, deps);
    log("info", "round lifecycle finished", {
      roundId: event.payload.roundId,
      closed: result.closed,
      claimed: result.claimed,
    });
    return result;
  }
}
