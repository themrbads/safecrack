// Doing one planned action on chain. Used by the round Workflow (steps), by the loop's backstop and by
// the pay queue, so all three behave the same. Rules, each backed by a test:
//   - read first: if the effect is already on chain the answer is "skipped", nothing is sent
//     (every step is safe to run twice, AGENTS.md "Events and idempotency");
//   - no signer means no send: shadow mode can never reach `chain.send`;
//   - the Railway guard runs before the first send of a pass (a second writer would race the old crank);
//   - a program error that only means "not yet" is `waiting`, "already done" is `skipped`, never a failure;
//   - an expired blockhash rebuilds the transaction with a fresh one, a 429 backs off, a low balance stops.
import { decodePool, decodeRound, decodeTicket } from "@safecrack/shared/accounts";
import type { Action } from "@safecrack/shared/crank-plan";
import { actionKey } from "@safecrack/shared/crank-plan";
import { backoffMs } from "@safecrack/shared/rpc-failover";
import type { Instruction, KeyPairSigner } from "@solana/kit";
import { BlockhashExpired, classify, ConfigError, OtherCrankActive } from "./chain/errors";
import { PROGRAM } from "./chain/instructions";
import * as ix from "./chain/instructions";
import type { ChainPort } from "./chain/ports";
import { MAX_TX_BYTES, signTx, txSize } from "./chain/tx";
import type { PoolConfig } from "./deployment";
import { log } from "./log";
import { finishRun, insertRun, ownSignatures, type RunRow } from "./store";
import { roundPda } from "@safecrack/shared/pdas";
import type { Address } from "@solana/kit";

export interface ExecDeps {
  db: D1Database;
  chain: ChainPort;
  /** null in shadow mode: nothing can be signed, so nothing can be sent. */
  signer: KeyPairSigner | null;
  pools: readonly PoolConfig[];
  opsAddress: string;
  mint: string;
  source: RunRow["source"];
  epoch?: number;
  /** Unix seconds. */
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Throws OtherCrankActive when somebody else is using the ops key. Called before each send. */
  guard: () => Promise<void>;
  /** Tries after an expired blockhash or a rate limit (default 3). */
  maxTries?: number;
}

export type Outcome =
  | { status: "confirmed"; signature: string }
  | { status: "skipped"; code: string }
  | { status: "waiting"; code: string }
  | { status: "failed"; code: string; fatal?: boolean };

const CONFIRM_POLLS = 20;
const CONFIRM_EVERY_MS = 1_500;

/** Is the Ops key in use by anyone but this Worker? Looks at the ops wallet's last few signatures. */
export function makeGuard(
  chain: ChainPort,
  db: D1Database,
  ops: string,
  now: () => number,
  windowSecs = 120,
): () => Promise<void> {
  let checkedAt = 0;
  return async () => {
    const t = now();
    if (t - checkedAt < 20) return; // once per pass is enough
    const recent = await chain.recentSignatures(ops, 10);
    const young = recent.filter((s) => s.blockTime !== null && t - s.blockTime <= windowSecs);
    if (young.length > 0) {
      const mine = await ownSignatures(
        db,
        young.map((s) => s.signature),
      );
      const stranger = young.find((s) => !mine.has(s.signature));
      if (stranger) throw new OtherCrankActive(stranger.blockTime ?? t);
    }
    checkedAt = t;
  };
}

/** Reads what the action needs and decides whether anything is left to do. */
async function prepare(
  d: ExecDeps,
  a: Action,
): Promise<{ skip: string } | { txs: Instruction[][] } | { waiting: string }> {
  const ops = d.opsAddress;
  const poolCfg = d.pools.find((p) => p.address === a.pool);
  switch (a.type) {
    case "open_round": {
      const round = await roundPda(PROGRAM, a.pool as Address, a.roundId);
      const { items } = await d.chain.accounts([round]);
      if (items[0]) return { skip: "already_open" };
      return {
        txs: [
          [await ix.openRound({ pool: a.pool, roundId: a.roundId, payer: ops, authority: ops })],
        ],
      };
    }
    case "record_price": {
      const { items } = await d.chain.accounts([a.pool, a.round]);
      if (!items[0] || !items[1]) return { skip: "account_missing" };
      const pool = decodePool(items[0].data);
      const round = decodeRound(items[1].data);
      if (round.state !== 0) return { skip: "round_closed" };
      const points = a.phase === 0 ? round.start : round.end;
      if (points.slice(0, pool.nFeeds).every((p) => p.publishTs !== 0n))
        return { skip: "already_recorded" };
      return {
        txs: [
          [
            ix.recordPrice({
              pool: a.pool,
              round: a.round,
              phase: a.phase,
              feed0: pool.feedAccounts[0] as string,
              feed1: pool.nFeeds > 1 ? (pool.feedAccounts[1] as string) : null,
            }),
          ],
        ],
      };
    }
    case "settle":
    case "void_round": {
      const { items } = await d.chain.accounts([a.round]);
      if (!items[0]) return { skip: "account_missing" };
      if (decodeRound(items[0].data).state !== 0) return { skip: "already_closed" };
      return {
        txs: [
          [
            a.type === "settle"
              ? ix.settle({ pool: a.pool, round: a.round })
              : ix.voidRound({ pool: a.pool, round: a.round, authority: ops }),
          ],
        ],
      };
    }
    case "claim": {
      if (!poolCfg) return { skip: "unknown_pool" };
      const { items } = await d.chain.accounts(a.tickets);
      const live = a.tickets.flatMap((t, i) => {
        const acc = items[i];
        return acc ? [{ address: t, ticket: decodeTicket(acc.data) }] : [];
      });
      if (live.length === 0) return { skip: "already_claimed" };
      const per = await Promise.all(
        live.map(async ({ address, ticket }) => {
          const ixs: Instruction[] = [];
          let posterToken: Address | null = null;
          if (ticket.hasPoster) {
            // A poster's token account may not exist yet: create it (idempotent), the ops wallet pays rent.
            posterToken = await ix.ataOf(ticket.poster, d.mint);
            ixs.push(
              ix.createAtaIdempotent({
                payer: ops,
                ata: posterToken,
                owner: ticket.poster,
                mint: d.mint,
              }),
            );
          }
          ixs.push(
            ix.claim({
              pool: a.pool,
              round: a.round,
              ticket: address,
              rentPayer: ticket.rentPayer,
              vault: poolCfg.vault,
              mint: d.mint,
              ownerToken: await ix.ataOf(ticket.owner, d.mint),
              posterToken,
            }),
          );
          return ixs;
        }),
      );
      // Pack tickets into transactions that fit the packet limit.
      const txs: Instruction[][] = [];
      let cur: Instruction[] = [];
      for (const ixs of per) {
        if (cur.length > 0 && txSize(ops, [...cur, ...ixs]) > MAX_TX_BYTES) {
          txs.push(cur);
          cur = [];
        }
        cur = [...cur, ...ixs];
      }
      if (cur.length > 0) txs.push(cur);
      return { txs };
    }
  }
}

/** Wait for a sent transaction. Returns when it is confirmed; throws BlockhashExpired when it can no longer land. */
async function confirm(d: ExecDeps, signature: string, lastValid: bigint): Promise<void> {
  for (let i = 0; i < CONFIRM_POLLS; i++) {
    const s = await d.chain.state(signature);
    if (s === "confirmed") return;
    if (s === "failed") throw new ConfigError("transaction failed on chain");
    await d.sleep(CONFIRM_EVERY_MS);
    if (i % 4 === 3 && (await d.chain.blockHeight()) > lastValid) {
      if ((await d.chain.state(signature)) === "confirmed") return;
      throw new BlockhashExpired();
    }
  }
  throw new BlockhashExpired();
}

async function sendOne(d: ExecDeps, a: Action, ixs: Instruction[]): Promise<string> {
  const signer = d.signer as KeyPairSigner;
  const tries = d.maxTries ?? 3;
  let lastErr: unknown;
  for (let attempt = 0; attempt < tries; attempt++) {
    const started = d.now();
    let runId: number | null = null;
    try {
      await d.guard();
      const bh = await d.chain.blockhash();
      const { wire, signature } = await signTx(signer, ixs, bh);
      // Recorded before the send so a crash after it still leaves the signature for the Railway guard.
      runId = await insertRun(d.db, {
        action: a,
        status: "sent",
        signature,
        attempts: attempt + 1,
        source: d.source,
        epoch: d.epoch,
        startedAt: started,
      });
      await d.chain.send(wire, bh.endpoint);
      await confirm(d, signature, bh.lastValidBlockHeight);
      await finishRun(d.db, runId, { status: "confirmed", finishedAt: d.now() });
      return signature;
    } catch (e) {
      lastErr = e;
      const c = classify(e);
      if (runId !== null)
        await finishRun(d.db, runId, {
          status: c.kind === "done" || c.kind === "wait" ? "skipped" : "failed",
          errorCode: c.code,
          finishedAt: d.now(),
        });
      if (e instanceof OtherCrankActive) throw e;
      if (c.kind === "blockhash") continue;
      if (c.kind === "backoff") {
        await d.sleep(backoffMs(attempt));
        continue;
      }
      throw e;
    }
  }
  throw lastErr;
}

export async function performAction(d: ExecDeps, a: Action): Promise<Outcome> {
  const key = actionKey(a);
  try {
    const prep = await prepare(d, a);
    if ("skip" in prep) return { status: "skipped", code: prep.skip };
    if ("waiting" in prep) return { status: "waiting", code: prep.waiting };
    if (!d.signer) return { status: "failed", code: "no_signer", fatal: true };
    let last = "";
    for (const ixs of prep.txs) last = await sendOne(d, a, ixs);
    log("info", "action done", { key, sig: last.slice(0, 12), source: d.source });
    return { status: "confirmed", signature: last };
  } catch (e) {
    if (e instanceof OtherCrankActive) throw e;
    const c = classify(e);
    if (c.kind === "done") return { status: "skipped", code: c.code };
    if (c.kind === "wait") return { status: "waiting", code: c.code };
    log(c.kind === "fatal" ? "error" : "warn", "action failed", {
      key,
      kind: c.kind,
      code: c.code,
      source: d.source,
    });
    return { status: "failed", code: c.code, fatal: c.kind === "fatal" };
  }
}
