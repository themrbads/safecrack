// Shared helpers for the security tests: the game test's transaction builders, a fake chain, and
// a way to call the Worker with feature flags turned on and a chosen network address.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { roundPda, ticketPda } from "@safecrack/shared";
import {
  type Address,
  address,
  appendTransactionMessageInstructions,
  type Blockhash,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
  type Instruction,
  type KeyPairSigner,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Transaction,
} from "@solana/kit";
import { beforeAll, beforeEach } from "vitest";
import worker from "../../src/index";
import { CRYPTO_POOL, CRYPTO_VAULT, PROGRAM_ID } from "../../src/lib/game/deployment";
import { resetBudgetCache } from "../../src/lib/game/budget";
import { ownerTokenAccount, resetReadsCache } from "../../src/lib/game/reads";
import { enterInstruction } from "../../src/lib/game/tickets";
import type { Env } from "../../src/lib/env";
import { resetLocalLimits } from "../../src/lib/rate-limit";
import { getHotKey } from "../../src/lib/solana/hot-key";
import { resetBlockhashCache } from "../../src/lib/solana/rpc";
import { BASE, ctxSlot, mockRpc, randomAddress, randomSignature } from "../helpers";

const BLOCKHASH = { blockhash: randomAddress() as Blockhash, lastValidBlockHeight: 1000n };

export let hot: KeyPairSigner;
export function useHotKey() {
  beforeAll(async () => {
    hot = await getHotKey(env);
  });
  beforeEach(() => {
    resetReadsCache();
    resetBudgetCache();
    resetBlockhashCache();
    resetLocalLimits();
  });
}

export function buildTx(ixs: Instruction[], feePayer: Address = hot.address): Transaction {
  const msg = pipe(
    createTransactionMessage({ version: "legacy" }),
    (m) => setTransactionMessageFeePayer(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(BLOCKHASH, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  return compileTransaction(msg);
}

export async function ticketIx(
  owner: Address,
  overrides: Partial<Parameters<typeof enterInstruction>[0]> = {},
) {
  const round = await roundPda(PROGRAM_ID, CRYPTO_POOL, 67);
  return enterInstruction({
    pool: CRYPTO_POOL,
    round,
    ticket: await ticketPda(PROGRAM_ID, round, owner, 22),
    owner,
    payer: hot.address,
    ownerToken: await ownerTokenAccount(owner),
    vault: CRYPTO_VAULT,
    picks: 22,
    poster: address("11111111111111111111111111111111"),
    ...overrides,
  });
}

export const wire = (tx: Transaction) => getBase64EncodedWireTransaction(tx);
export const decode = (b: string) => getTransactionDecoder().decode(getBase64Encoder().encode(b));

/** RPC for prepare/relay/state; returns the sent transactions. */
export function chainMock(extra: Record<string, (p: unknown[]) => unknown> = {}) {
  const sent: string[] = [];
  const calls = mockRpc({
    getLatestBlockhash: () => ({
      ...ctxSlot,
      value: { blockhash: BLOCKHASH.blockhash, lastValidBlockHeight: 1000 },
    }),
    sendTransaction: (p) => {
      sent.push(p[0] as string);
      return randomSignature();
    },
    getSignatureStatuses: () => ({
      ...ctxSlot,
      value: [
        {
          slot: 5,
          confirmations: 1,
          err: null,
          confirmationStatus: "confirmed",
          status: { Ok: null },
        },
      ],
    }),
    getAccountInfo: () => ({ ...ctxSlot, value: null }),
    getBalance: () => ({ ...ctxSlot, value: 1_000_000_000 }),
    ...extra,
  });
  return { sent, calls };
}

/** Call the Worker with flags (or other vars) overridden, as a chosen network address. */
export async function callWith(
  path: string,
  overrides: Partial<Env>,
  init: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    cookie?: string;
    ip?: string;
  } = {},
): Promise<Response> {
  const ctx = createExecutionContext();
  const headers: Record<string, string> = { ...init.headers };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.ip) headers["cf-connecting-ip"] = init.ip;
  if (init.cookie) headers.cookie = init.cookie;
  const req = new Request(`${BASE}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const res = await worker.fetch(
    req as Parameters<typeof worker.fetch>[0],
    { ...env, ...overrides },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

export const relayWith = (overrides: Partial<Env>, tx: Transaction, ip = "10.9.0.1") =>
  callWith("/api/v1/game/relay", overrides, { body: { tx: wire(tx) }, ip });

export async function signedTicket(owner: KeyPairSigner): Promise<Transaction> {
  return partiallySignTransaction([owner.keyPair], buildTx([await ticketIx(owner.address)]));
}

export { ctxSlot, mockRpc, randomAddress, randomSignature };
