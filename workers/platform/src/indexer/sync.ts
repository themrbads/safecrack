// Owned by workstream: indexer. One bounded, resumable step of chain → D1 syncing.
//
// The program's signature history is split at `head` (the newest signature the indexer has
// reached going forward):
//   forward:  everything newer than `head`, oldest first, so live events come out in order;
//   backfill: everything up to and including `head`, walking back page by page with `before`,
//             until a short page shows we reached the deploy.
// Both directions keep their position in `indexer_cursor`, and it moves past every signature
// that was dealt with before a failure, so a step that dies half-way (RPC down, D1 error)
// keeps its progress and the next one carries on. One signature the RPC can't return is
// skipped after a few tries (see `ingest`) so it can't block the cron forever. Each step
// fetches at most `maxTx` transactions, which keeps it inside the Worker limits (50
// subrequests, 10 ms CPU). The backfill reads `finalized`; the live forward poll `confirmed`.
import type { SafecrackEvent } from "@safecrack/shared";
import { isSubrequestLimit } from "../lib/cron-budget";
import { log } from "../lib/log";
import { applyTransactions, chunks, type Source } from "./apply";
import { type DecodedTx, decodeTransaction, type RawTx } from "./decode";
import { type Commitment, type Rpc, RpcError, type SignatureInfo } from "./rpc";

export interface Cursor {
  head: string | null;
  backfillBefore: string | null;
  backfillDone: boolean;
}

export interface StepResult {
  forward: { pending: number; applied: number };
  backfill: { applied: number; done: boolean };
  newEvents: SafecrackEvent[];
  deferred?: boolean;
  cursor: Cursor;
}

const MAX_FORWARD_PAGES = 5;

export async function readCursor(db: D1Database): Promise<Cursor> {
  const rows = await db
    .prepare("SELECT name, value FROM indexer_cursor")
    .all<{ name: string; value: string | null }>();
  const m = new Map(rows.results.map((r) => [r.name, r.value]));
  return {
    head: m.get("head") ?? null,
    backfillBefore: m.get("backfill_before") ?? null,
    backfillDone: m.get("backfill_done") === "1",
  };
}

async function writeCursor(db: D1Database, c: Cursor): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const put = (name: string, value: string | null) =>
    db
      .prepare(
        `INSERT INTO indexer_cursor (name, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(name, value, now);
  await db.batch([
    put("head", c.head),
    put("backfill_before", c.backfillBefore),
    put("backfill_done", c.backfillDone ? "1" : "0"),
  ]);
}

const PENDING_EVENTS = Symbol("pendingEvents");

/**
 * Throw `error` without losing events that were already committed: the cron reads them back
 * with `eventsOf` and publishes them. Only an object can carry them; anything else is wrapped.
 */
function failWith(error: unknown, events: SafecrackEvent[]): never {
  const carrier = typeof error === "object" && error !== null ? error : new Error(String(error));
  if (events.length) Object.defineProperty(carrier, PENDING_EVENTS, { value: events });
  throw carrier;
}

export function eventsOf(error: unknown): SafecrackEvent[] {
  return ((error as { [PENDING_EVENTS]?: SafecrackEvent[] } | null)?.[PENDING_EVENTS] ??
    []) as SafecrackEvent[];
}

/** After this many failed fetches, and once it's this old, a signature is skipped. */
export const MISSING_MAX_ATTEMPTS = 3;
export const MISSING_MIN_AGE_SECS = 300;

interface Ingested {
  applied: number;
  newEvents: SafecrackEvent[];
  /** How many of the given signatures were dealt with (applied, known, failed or skipped). */
  consumed: number;
  /** Set when an upstream RPC failure stopped the batch early (rethrown after the cursor moves). */
  error?: unknown;
}

/**
 * Fetch, decode and apply `sigs` in the given order, as far as possible. A signature the RPC
 * can't return yet (null, or an error for that request) stops the batch, so the cursor waits
 * for it; after MISSING_MAX_ATTEMPTS tries and MISSING_MIN_AGE_SECS it is recorded as skipped
 * in `indexer_missing` (retried by `retryMissing`) and the batch moves on. An upstream failure
 * (network, HTTP) also stops the batch; what was fetched before it is still applied.
 */
async function ingest(
  db: D1Database,
  rpc: Rpc,
  sigs: SignatureInfo[],
  source: Source,
  programId: string,
  commitment: Commitment,
  now = Math.floor(Date.now() / 1000),
  ensureCompletion?: (calls: number) => void,
): Promise<Ingested> {
  const known = new Set<string>();
  const missing = new Map<string, number>();
  for (const part of chunks(sigs.map((s) => s.signature))) {
    const q = part.map(() => "?").join(",");
    const [done, miss] = await db.batch([
      db.prepare(`SELECT signature FROM indexed_txs WHERE signature IN (${q})`).bind(...part),
      db
        .prepare(`SELECT signature, attempts FROM indexer_missing WHERE signature IN (${q})`)
        .bind(...part),
    ]);
    for (const r of (done?.results ?? []) as { signature: string }[]) known.add(r.signature);
    for (const r of (miss?.results ?? []) as { signature: string; attempts: number }[]) {
      missing.set(r.signature, r.attempts);
    }
  }

  const decoded: DecodedTx[] = [];
  let consumed = 0;
  // Committed only after the apply fits the budget, so a deferral never counts as an attempt.
  // `writesFrom` is how many signatures were consumed before the first of them was queued.
  const writes: D1PreparedStatement[] = [];
  let writesFrom = 0;
  const queue = (stmt: D1PreparedStatement) => {
    if (!writes.length) writesFrom = consumed;
    writes.push(stmt);
  };
  const recovered: D1PreparedStatement[] = [];
  const clearMissing = (signature: string) =>
    recovered.push(db.prepare("DELETE FROM indexer_missing WHERE signature = ?").bind(signature));
  let error: unknown;
  for (const s of sigs) {
    if (known.has(s.signature)) {
      if (missing.has(s.signature)) clearMissing(s.signature);
      consumed++;
      continue;
    }
    if (s.err !== null && s.err !== undefined) {
      // Failed on chain: nothing to fetch. Recorded like the webhook records one (ok = 0).
      queue(
        db
          .prepare(
            `INSERT INTO indexed_txs (signature, slot, block_time, ok, source) VALUES (?, ?, ?, 0, ?)
             ON CONFLICT(signature) DO NOTHING`,
          )
          .bind(s.signature, s.slot, s.blockTime ?? null, source),
      );
      consumed++;
      continue;
    }
    let tx: RawTx | null = null;
    let reason = "not found";
    try {
      tx = await rpc.getTransaction(s.signature, commitment);
    } catch (err) {
      if (!(err instanceof RpcError) || err.kind === "upstream") {
        error = err;
        break;
      }
      reason = err.message;
    }
    if (tx) {
      decoded.push(decodeTransaction(tx, programId));
      if (missing.has(s.signature)) clearMissing(s.signature);
      consumed++;
      continue;
    }
    const attempts = (missing.get(s.signature) ?? 0) + 1;
    const old = s.blockTime == null || now - s.blockTime >= MISSING_MIN_AGE_SECS;
    const skip = attempts >= MISSING_MAX_ATTEMPTS && old;
    queue(
      db
        .prepare(
          `INSERT INTO indexer_missing (signature, slot, block_time, attempts, skipped, last_error, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(signature) DO UPDATE SET attempts = excluded.attempts,
             skipped = excluded.skipped, last_error = excluded.last_error,
             updated_at = excluded.updated_at`,
        )
        .bind(s.signature, s.slot, s.blockTime ?? null, attempts, skip ? 1 : 0, reason, now),
    );
    if (!skip) break; // wait for it: the next step tries again
    log("warn", "indexer.tx_skipped", { signature: s.signature, attempts, reason });
    consumed++;
  }
  const pendingCalls = Number(writes.length > 0) + (recovered.length ? 1 : 0);
  ensureCompletion?.(pendingCalls);
  const r = await applyTransactions(db, decoded, source, {
    ensureD1: ensureCompletion ? (calls) => ensureCompletion(calls + pendingCalls) : undefined,
  });
  // The apply is committed and its events are returned whatever happens below.
  if (writes.length) {
    try {
      await db.batch(writes);
    } catch (err) {
      // Without the skip record the cursor must not pass those signatures: they are tried again.
      consumed = Math.min(consumed, writesFrom);
      if (isSubrequestLimit(err)) error ??= err;
      else log("warn", "indexer.bookkeeping_failed", { err: String(err) });
    }
  }
  if (recovered.length) {
    // A recovered row left behind is cleared by `retryMissing` once it finds the signature known.
    try {
      await db.batch(recovered);
    } catch (err) {
      if (isSubrequestLimit(err)) error ??= err;
      else log("warn", "indexer.bookkeeping_failed", { err: String(err) });
    }
  }
  return { applied: r.applied, newEvents: r.newEvents, consumed, error };
}

/**
 * Retry signatures that were skipped (the cron calls this on its reconcile tick). Each one that
 * can now be fetched is applied and leaves `indexer_missing`.
 */
export async function retryMissing(
  deps: { db: D1Database; rpc: Rpc; programId: string; ensureD1?: (calls: number) => void },
  limit = 5,
): Promise<{ retried: number; applied: number; newEvents: SafecrackEvent[]; deferred?: boolean }> {
  const rows = await deps.db
    .prepare(
      `SELECT signature, slot, block_time FROM indexer_missing WHERE skipped = 1
       ORDER BY updated_at LIMIT ?`,
    )
    .bind(limit)
    .all<{ signature: string; slot: number; block_time: number | null }>();
  const now = Math.floor(Date.now() / 1000);
  let applied = 0;
  let retried = 0;
  const newEvents: SafecrackEvent[] = [];
  for (const row of rows.results) {
    const sig = { signature: row.signature, slot: row.slot, err: null, blockTime: row.block_time };
    let r: Ingested;
    try {
      r = await ingest(
        deps.db,
        deps.rpc,
        [sig],
        "poll",
        deps.programId,
        "finalized",
        now,
        deps.ensureD1,
      );
    } catch (err) {
      if (isSubrequestLimit(err)) return { retried, applied, newEvents, deferred: true };
      failWith(err, newEvents);
    }
    applied += r.applied;
    newEvents.push(...r.newEvents);
    if (isSubrequestLimit(r.error)) return { retried, applied, newEvents, deferred: true };
    if (r.error) failWith(r.error, newEvents);
    retried++;
  }
  return { retried, applied, newEvents };
}

export async function syncStep(
  deps: { db: D1Database; rpc: Rpc; programId: string; ensureD1?: (calls: number) => void },
  opts: { maxTx?: number; backfill?: boolean; now?: number } = {},
): Promise<StepResult> {
  const { db, rpc, programId, ensureD1 } = deps;
  // An ingest that applies rows must always be able to checkpoint its cursor.
  const ensurePage = ensureD1 ? (calls: number) => ensureD1(calls + 1) : undefined;
  let budget = opts.maxTx ?? 10;
  const cursor = await readCursor(db);
  const result: StepResult = {
    forward: { pending: 0, applied: 0 },
    backfill: { applied: 0, done: cursor.backfillDone },
    newEvents: [],
    cursor,
  };

  if (!cursor.head) {
    // Start both directions at the newest finalized signature; it belongs to the backfill side.
    const [newest] = await rpc.getSignatures(programId, { limit: 1, commitment: "finalized" });
    if (!newest) {
      result.backfill.done = cursor.backfillDone = true;
      await writeCursor(db, cursor);
      return result;
    }
    const r = await ingest(
      db,
      rpc,
      [newest],
      "backfill",
      programId,
      "finalized",
      opts.now,
      ensurePage,
    );
    if (r.error) throw r.error;
    if (!r.consumed) return result; // not fetchable yet: try again next step
    result.backfill.applied += r.applied;
    cursor.head = cursor.backfillBefore = newest.signature;
    budget--;
    await writeCursor(db, cursor);
  }

  // Forward: everything after head. Pages come newest first, so collect, then go oldest first.
  const newer: SignatureInfo[] = [];
  let before: string | undefined;
  for (let page = 0; page < MAX_FORWARD_PAGES; page++) {
    const got = await rpc.getSignatures(programId, {
      until: cursor.head as string,
      before,
      limit: 1000,
    });
    newer.push(...got);
    if (got.length < 1000) break;
    before = got[got.length - 1]?.signature;
  }
  const oldestFirst = newer.reverse();
  result.forward.pending = oldestFirst.length;
  const take = oldestFirst.slice(0, Math.max(0, budget));
  if (take.length) {
    const r = await ingest(db, rpc, take, "poll", programId, "confirmed", opts.now, ensurePage);
    result.forward.applied = r.applied;
    result.newEvents.push(...r.newEvents);
    if (r.consumed) {
      cursor.head = (take[r.consumed - 1] as SignatureInfo).signature;
      await writeCursor(db, cursor);
    }
    if (isSubrequestLimit(r.error)) return { ...result, deferred: true };
    if (r.error) failWith(r.error, result.newEvents);
    if (r.consumed < take.length) return result; // waiting on one signature
    budget -= take.length;
  }

  // Backfill: older than backfillBefore, one finalized page per step, newest first so the
  // cursor can stop part-way.
  if (opts.backfill !== false && !cursor.backfillDone && budget > 0) {
    let page: SignatureInfo[];
    let r: Ingested;
    try {
      page = await rpc.getSignatures(programId, {
        before: cursor.backfillBefore ?? undefined,
        limit: budget,
        commitment: "finalized",
      });
      r = await ingest(db, rpc, page, "backfill", programId, "finalized", opts.now, ensurePage);
    } catch (error) {
      if (isSubrequestLimit(error)) return { ...result, deferred: true };
      failWith(error, result.newEvents);
    }
    result.backfill.applied += r.applied;
    if (r.consumed) cursor.backfillBefore = (page[r.consumed - 1] as SignatureInfo).signature;
    if (r.consumed === page.length && page.length < budget) cursor.backfillDone = true;
    result.backfill.done = cursor.backfillDone;
    await writeCursor(db, cursor);
    if (isSubrequestLimit(r.error)) return { ...result, deferred: true };
    if (r.error) failWith(r.error, result.newEvents);
  }
  return result;
}

export async function resetReadModel(db: D1Database): Promise<void> {
  await db.batch(
    [
      "pools",
      "rounds",
      "tickets",
      "price_snapshots",
      "chain_events",
      "indexed_txs",
      "indexer_missing",
      "indexer_cursor",
    ].map((t) => db.prepare(`DELETE FROM ${t}`)),
  );
}
