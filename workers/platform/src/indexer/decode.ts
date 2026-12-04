// Owned by workstream: indexer. Turns a `getTransaction` (json encoding) result, or one item of
// a Helius raw webhook payload (same shape), into the Safecrack instructions it ran, each with
// the Anchor events it emitted. Instruction data and accounts are always decoded; events are a
// bonus. If the logs are missing or truncated the indexer still works from instruction data.
import { decodeEvent, decodeInstruction, PROGRAM_ID, type Value } from "./idl-coder";

interface CompiledIx {
  programIdIndex: number;
  accounts: number[];
  data: string;
}

interface TokenBalance {
  accountIndex: number;
  uiTokenAmount: { amount: string };
}

/** The fields of a `getTransaction` json result that the indexer reads. */
export interface RawTx {
  slot: number;
  blockTime?: number | null;
  transaction: {
    signatures: string[];
    message: {
      accountKeys: (string | { pubkey: string })[];
      instructions: CompiledIx[];
    };
  };
  meta: {
    err: unknown;
    logMessages?: string[] | null;
    innerInstructions?: { index: number; instructions: CompiledIx[] }[] | null;
    loadedAddresses?: { writable: string[]; readonly: string[] } | null;
    preTokenBalances?: TokenBalance[] | null;
    postTokenBalances?: TokenBalance[] | null;
  } | null;
}

export interface ProgramEvent {
  name: string;
  data: { [k: string]: Value };
}

export interface ProgramIx {
  /** Index of the top-level instruction this ran in (part of every chain event id). */
  ixIndex: number;
  /** Which Safecrack call this is inside its top-level group (0 for the usual single call). */
  call: number;
  inner: boolean;
  name: string;
  args: { [k: string]: Value };
  accounts: Record<string, string>;
  /** Events emitted while this instruction ran, in order. Empty when logs are unavailable. */
  events: ProgramEvent[];
}

export interface DecodedTx {
  signature: string;
  slot: number;
  blockTime: number | null;
  ok: boolean;
  /** False when the log was truncated or missing, so events may be incomplete. */
  logsComplete: boolean;
  ixs: ProgramIx[];
  /** Token account address to its balance change in base units (from pre/post balances). */
  tokenDeltas: Map<string, bigint>;
}

const INVOKE = /^Program (\w+) invoke \[(\d+)\]$/;
const EXIT = /^Program (\w+) (success|failed)/;
const DATA = "Program data: ";

export function isRawTx(v: unknown): v is RawTx {
  const t = v as RawTx;
  return (
    typeof t === "object" &&
    t !== null &&
    typeof t.slot === "number" &&
    Array.isArray(t.transaction?.signatures) &&
    Array.isArray(t.transaction?.message?.accountKeys) &&
    Array.isArray(t.transaction?.message?.instructions)
  );
}

/** Does this transaction touch the Safecrack program at all? */
export function touchesProgram(tx: RawTx, programId = PROGRAM_ID): boolean {
  return accountKeys(tx).includes(programId);
}

function accountKeys(tx: RawTx): string[] {
  const keys = tx.transaction.message.accountKeys.map((k) =>
    typeof k === "string" ? k : k.pubkey,
  );
  const loaded = tx.meta?.loadedAddresses;
  if (loaded) keys.push(...loaded.writable, ...loaded.readonly);
  return keys;
}

/**
 * Events per Safecrack invocation, read from the program log. Key `<top>:<n>`: the n-th time
 * the program was invoked inside top-level instruction `top` (at any depth). The log's invoke
 * lines come in execution order, the same order as the top-level instruction followed by its
 * `innerInstructions`, so the n-th invoke is the n-th Safecrack instruction of that group.
 */
function eventsFromLogs(logs: string[], programId: string) {
  const byCall = new Map<string, ProgramEvent[]>();
  const stack: { program: string; key: string | null }[] = [];
  let top = -1;
  let calls = 0;
  let complete = true;
  for (const line of logs) {
    const invoke = INVOKE.exec(line);
    if (invoke) {
      if (invoke[2] === "1") {
        top++;
        calls = 0;
      }
      const program = invoke[1] as string;
      stack.push({ program, key: program === programId ? `${top}:${calls++}` : null });
      continue;
    }
    if (EXIT.test(line)) {
      stack.pop();
      continue;
    }
    const current = stack[stack.length - 1];
    if (line.startsWith(DATA) && current?.key) {
      const ev = decodeEvent(line.slice(DATA.length));
      if (ev) byCall.set(current.key, [...(byCall.get(current.key) ?? []), ev]);
      continue;
    }
    if (line === "Log truncated") complete = false;
  }
  return { byCall, complete };
}

export function decodeTransaction(tx: RawTx, programId = PROGRAM_ID): DecodedTx {
  const keys = accountKeys(tx);
  const logs = tx.meta?.logMessages;
  const { byCall, complete } = logs
    ? eventsFromLogs(logs, programId)
    : { byCall: new Map<string, ProgramEvent[]>(), complete: false };

  const inner = new Map<number, CompiledIx[]>();
  for (const group of tx.meta?.innerInstructions ?? []) inner.set(group.index, group.instructions);

  const ixs: ProgramIx[] = [];
  tx.transaction.message.instructions.forEach((top, ixIndex) => {
    const candidates: [CompiledIx, boolean][] = [
      [top, false],
      ...(inner.get(ixIndex) ?? []).map((ix) => [ix, true] as [CompiledIx, boolean]),
    ];
    let calls = 0;
    for (const [ix, isInner] of candidates) {
      if (keys[ix.programIdIndex] !== programId) continue;
      const call = calls++; // counted even if it doesn't decode, to stay aligned with the log
      const key = `${ixIndex}:${call}`;
      const decoded = decodeInstruction(
        ix.data,
        ix.accounts.map((i) => keys[i] as string),
      );
      if (!decoded) continue;
      ixs.push({ ixIndex, call, inner: isInner, ...decoded, events: byCall.get(key) ?? [] });
    }
  });

  const tokenDeltas = new Map<string, bigint>();
  const pre = new Map((tx.meta?.preTokenBalances ?? []).map((b) => [b.accountIndex, b]));
  for (const post of tx.meta?.postTokenBalances ?? []) {
    const before = BigInt(pre.get(post.accountIndex)?.uiTokenAmount.amount ?? "0");
    const key = keys[post.accountIndex];
    if (key) tokenDeltas.set(key, BigInt(post.uiTokenAmount.amount) - before);
  }

  return {
    signature: tx.transaction.signatures[0] as string,
    slot: tx.slot,
    blockTime: tx.blockTime ?? null,
    ok: tx.meta ? tx.meta.err === null || tx.meta.err === undefined : false,
    logsComplete: Boolean(logs) && complete,
    ixs,
    tokenDeltas,
  };
}
