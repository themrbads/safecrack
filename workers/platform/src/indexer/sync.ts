// Owned by workstream: indexer. One bounded, resumable step of chain → D1 syncing.
//
// The program's signature history is split at `head` (the newest signature the indexer has
// reached going forward):
//   forward:  everything newer than `head`, oldest first, so live events come out in order;
//   backfill: everything up to and including `head`, walking back page by page with `before`,
//             until a short page shows we reached the deploy.
// Both directions keep their position in `indexer_cursor`, so a step that fails (RPC down,
// D1 error) is simply retried by the next one. Each step fetches at most `maxTx`
// transactions, which keeps it inside the Worker limits (50 subrequests, 10 ms CPU).
import type { SafecrackEvent } from "@safecrack/shared";
import { applyTransactions, chunks, type Source } from "./apply";
import { decodeTransaction } from "./decode";
import type { Rpc, SignatureInfo } from "./rpc";

export interface Cursor {
  head: string | null;
  backfillBefore: string | null;
  backfillDone: boolean;
}

export interface StepResult {
  forward: { pending: number; applied: number };
  backfill: { applied: number; done: boolean };
  newEvents: SafecrackEvent[];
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

/** Fetch, decode and apply the given signatures (oldest first). Throws if any fetch fails. */
async function ingest(
  db: D1Database,
  rpc: Rpc,
  sigs: SignatureInfo[],
  source: Source,
  programId: string,
) {
  // Failed transactions change nothing on chain: don't spend credits fetching them.
  const ok = sigs.filter((s) => s.err === null || s.err === undefined);
  const known = new Set<string>();
  for (const part of chunks(ok.map((s) => s.signature))) {
    const rows = await db
      .prepare(
        `SELECT signature FROM indexed_txs WHERE signature IN (${part.map(() => "?").join(",")})`,
      )
      .bind(...part)
      .all<{ signature: string }>();
    for (const r of rows.results) known.add(r.signature);
  }
  const decoded = [];
  for (const s of ok) {
    if (known.has(s.signature)) continue; // already delivered by the webhook
    const tx = await rpc.getTransaction(s.signature);
    if (!tx) throw new Error(`transaction ${s.signature} not found yet`);
    decoded.push(decodeTransaction(tx, programId));
  }
  return applyTransactions(db, decoded, source);
}

export async function syncStep(
  deps: { db: D1Database; rpc: Rpc; programId: string },
  opts: { maxTx?: number; backfill?: boolean } = {},
): Promise<StepResult> {
  const { db, rpc, programId } = deps;
  let budget = opts.maxTx ?? 20;
  const cursor = await readCursor(db);
  const result: StepResult = {
    forward: { pending: 0, applied: 0 },
    backfill: { applied: 0, done: cursor.backfillDone },
    newEvents: [],
    cursor,
  };

  if (!cursor.head) {
    const [newest] = await rpc.getSignatures(programId, { limit: 1 });
    if (!newest) {
      result.backfill.done = cursor.backfillDone = true;
      await writeCursor(db, cursor);
      return result;
    }
    // Start both directions at the newest signature; it belongs to the backfill side.
    const r = await ingest(db, rpc, [newest], "backfill", programId);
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
    const r = await ingest(db, rpc, take, "poll", programId);
    result.forward.applied = r.applied;
    result.newEvents.push(...r.newEvents);
    cursor.head = (take[take.length - 1] as SignatureInfo).signature;
    budget -= take.length;
    await writeCursor(db, cursor);
  }

  // Backfill: older than backfillBefore, one page per step.
  if (opts.backfill !== false && !cursor.backfillDone && budget > 0) {
    const page = await rpc.getSignatures(programId, {
      before: cursor.backfillBefore ?? undefined,
      limit: budget,
    });
    const r = await ingest(db, rpc, [...page].reverse(), "backfill", programId);
    result.backfill.applied += r.applied;
    if (page.length) cursor.backfillBefore = (page[page.length - 1] as SignatureInfo).signature;
    if (page.length < budget) cursor.backfillDone = true;
    result.backfill.done = cursor.backfillDone;
    await writeCursor(db, cursor);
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
      "indexer_cursor",
    ].map((t) => db.prepare(`DELETE FROM ${t}`)),
  );
}
