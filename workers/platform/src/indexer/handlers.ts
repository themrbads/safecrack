// Owned by workstream: indexer. A small additive registry so competition features (duels,
// tournaments) can index their own program instructions without editing apply.ts.
//
// How it works: `applyTransactions` calls `runChainHandlers` once per decoded instruction, right
// after its own handler. A module registers per instruction name in `MODULES` below (one line per
// workstream, keep it sorted). A handler only queues SQL on the same writer as everything else, so
// its rows land in the same D1 batch (one SQL transaction) as the core rows, and a replay is a
// no-op as long as the handler's SQL is idempotent. Rules for handlers:
// - no awaits and no reads: everything a handler needs comes from `tx` and `ix`;
// - every statement must be safe to run twice and in any order (upserts that own their columns);
// - never write the core tables (pools, rounds, tickets, chain_events).
// A handler that throws is logged and skipped, so a bug in one feature can never stop the core
// read model. The missed rows come back with a force reindex (scripts/reindex.mjs).
import { duelHandlers } from "../challenges/handlers";
import { log } from "../lib/log";
import type { DecodedTx, ProgramIx } from "./decode";

/** The only write surface a handler gets: queue a statement on the transaction's batch. */
export interface HandlerWriter {
  add(sql: string, params: unknown[]): void;
}

export interface ChainHandlerCtx {
  tx: DecodedTx;
  ix: ProgramIx;
  writer: HandlerWriter;
}

export type ChainHandler = (ctx: ChainHandlerCtx) => void;

/** A feature's handlers, keyed by program instruction name (snake_case, as in the IDL). */
export type ChainHandlerModule = Record<string, ChainHandler>;

/** One entry per workstream, sorted by name. */
export const MODULES: ChainHandlerModule[] = [
  duelHandlers, // head-to-head
];

export function runChainHandlers(
  ctx: ChainHandlerCtx,
  modules: readonly ChainHandlerModule[] = MODULES,
): void {
  for (const mod of modules) {
    const handler = mod[ctx.ix.name];
    if (!handler) continue;
    // A handler that throws midway would leave half a feature's writes in the batch, so its
    // statements are held back and only queued once it returns.
    const scoped = scope(ctx.writer);
    try {
      handler({ ...ctx, writer: scoped });
      scoped.commit();
    } catch (err) {
      log("error", "indexer.handler_failed", {
        ix: ctx.ix.name,
        signature: ctx.tx.signature,
        err: String(err),
      });
    }
  }
}

function scope(target: HandlerWriter): HandlerWriter & { commit(): void } {
  const queued: [string, unknown[]][] = [];
  return {
    add: (sql, params) => void queued.push([sql, params]),
    commit: () => {
      for (const [sql, params] of queued) target.add(sql, params);
    },
  };
}
