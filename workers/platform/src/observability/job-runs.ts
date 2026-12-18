// Job results (F17.5.05: what happens when a background job fails). src/jobs.ts already keeps
// one failing job from stopping the others; this adds the memory: a `job_runs` row per job, so
// the health sampler and the status page can say "the leaderboard job has failed 4 times", and
// a `dead_letters` row for a queue message that ran out of retries.
//
// Write budget: a row is written when a job fails, when it recovers, and every 15 minutes for
// the rest (about 1,200 rows a day for 12 jobs), all in ONE D1 batch at the end of the tick.
import { isSubrequestLimit } from "../lib/cron-budget";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import { redact, reportError } from "./report";

export const HEARTBEAT_MINUTES = 15;
export const MAX_ERROR_CHARS = 200;

export interface JobResult {
  name: string;
  ok: boolean;
  ms: number;
  error?: string;
}

/** The one error that is not a failure: the job ran out of its share of the cron budget. */
export const isBudgetError = (err: unknown): boolean =>
  isSubrequestLimit(err) ||
  /too many subrequests|subrequest limit|D1 budget|cron budget/i.test(String(err));

/** Remember, per isolate, which jobs failed on their last run (to write the recovery row). */
const lastFailed = new Set<string>();
export function resetJobMemory(): void {
  lastFailed.clear();
}

/** Rows to write for one tick. Pure: the schedule rule lives here so it can be tested. */
export function rowsToWrite(results: JobResult[], scheduledTime: number): JobResult[] {
  const minute = new Date(scheduledTime).getUTCMinutes();
  const heartbeat = minute % HEARTBEAT_MINUTES === 0;
  return results.filter((r) => !r.ok || heartbeat || lastFailed.has(r.name));
}

export async function flushJobRuns(
  env: Env,
  results: JobResult[],
  scheduledTime: number,
): Promise<void> {
  const rows = rowsToWrite(results, scheduledTime);
  for (const r of results) {
    if (r.ok) lastFailed.delete(r.name);
    else lastFailed.add(r.name);
  }
  if (!rows.length) return;
  const at = Math.floor(scheduledTime / 1000);
  try {
    await env.DB.batch(
      rows.map((r) =>
        r.ok
          ? env.DB.prepare(
              `INSERT INTO job_runs (name, last_run_at, last_ok_at, consecutive_failures, last_ms)
               VALUES (?1, ?2, ?2, 0, ?3)
               ON CONFLICT(name) DO UPDATE SET last_run_at = ?2, last_ok_at = ?2,
                 consecutive_failures = 0, last_ms = ?3`,
            ).bind(r.name, at, r.ms)
          : env.DB.prepare(
              `INSERT INTO job_runs (name, last_run_at, last_fail_at, last_error, consecutive_failures, last_ms)
               VALUES (?1, ?2, ?2, ?3, 1, ?4)
               ON CONFLICT(name) DO UPDATE SET last_run_at = ?2, last_fail_at = ?2, last_error = ?3,
                 consecutive_failures = consecutive_failures + 1, last_ms = ?4`,
            ).bind(r.name, at, (r.error ?? "").slice(0, MAX_ERROR_CHARS), r.ms),
      ),
    );
  } catch (err) {
    // Health bookkeeping must never be the reason a tick fails.
    log("warn", "job_runs.write_failed", { err: String(err) });
  }
}

export interface RunnableJob {
  name: string;
  run(env: Env, ctx: ExecutionContext, scheduledTime: number, ...rest: never[]): Promise<void>;
}

/**
 * Wrap a job so its result is recorded and, on a real failure, reported. The error is rethrown:
 * runJobs keeps its own handling (it logs, and treats a budget error as a deferral).
 */
export function observe<J extends { name: string; run: (...args: never[]) => Promise<void> }>(
  job: J,
  results: JobResult[],
  env: Env,
  shouldSkip?: (name: string) => Promise<boolean>,
): J {
  const run = job.run as (...args: unknown[]) => Promise<void>;
  return {
    ...job,
    run: async (...args: unknown[]) => {
      if (shouldSkip && (await shouldSkip(job.name))) return;
      const started = Date.now();
      try {
        await run.apply(job, args);
        results.push({ name: job.name, ok: true, ms: Date.now() - started });
      } catch (err) {
        if (!isBudgetError(err)) {
          results.push({
            name: job.name,
            ok: false,
            ms: Date.now() - started,
            error: redact(String(err), MAX_ERROR_CHARS),
          });
          const ctx = args[1] as ExecutionContext | undefined;
          void reportError(env, ctx, err, { job: job.name });
        }
        throw err;
      }
    },
  } as J;
}

// ---------------------------------------------------------------------------------------------
// Queue dead letters

/** Matches `max_retries` of the events queue in wrangler.jsonc. */
export const QUEUE_MAX_ATTEMPTS = 3;

/**
 * Called by the queue consumer when a message failed. Returns true when it was written off as a
 * dead letter (the caller then acks it); false means "retry it". The events themselves remain in
 * `chain_events`, so nothing is lost: a dead letter only says "a consumer needs a look".
 */
export async function deadLetterIfSpent(
  env: Env,
  queue: string,
  attempts: number,
  eventIds: string[],
  err: unknown,
): Promise<boolean> {
  if (attempts < QUEUE_MAX_ATTEMPTS) return false;
  try {
    await env.DB.prepare(
      `INSERT INTO dead_letters (queue, attempts, event_ids, error, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5)`,
    )
      .bind(
        queue,
        attempts,
        JSON.stringify(eventIds.slice(0, 20)),
        redact(String(err), MAX_ERROR_CHARS),
        Math.floor(Date.now() / 1000),
      )
      .run();
    return true;
  } catch (dbErr) {
    // Could not even write the note: let the queue retry (its own limit then drops it).
    log("error", "queue.dead_letter_write_failed", { err: String(dbErr) });
    return false;
  }
}
