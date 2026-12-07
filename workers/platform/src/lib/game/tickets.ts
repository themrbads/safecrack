// Owned by workstream: platform-core. Ticket transactions, ported from ops/server.mjs and
// ops/state.mjs: /prepare builds an unsigned `enter` with the hot key as fee payer, /relay checks
// a player-signed one (checkRelayTx), co-signs it as fee payer and sends it.
import { ticketPda } from "@safecrack/shared";
import {
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  getSetComputeUnitPriceInstruction,
} from "@solana-program/compute-budget";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import {
  AccountRole,
  type Address,
  address,
  appendTransactionMessageInstructions,
  type Blockhash,
  type CompiledTransactionMessage,
  compileTransaction,
  createTransactionMessage,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getPublicKeyFromAddress,
  getTransactionDecoder,
  type Instruction,
  type KeyPairSigner,
  partiallySignTransaction,
  pipe,
  type ReadonlyUint8Array,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Transaction,
  verifySignature,
} from "@solana/kit";
import { ApiException } from "../errors";
import { memoAsync } from "../memo";
import { ownerTokenAccount, roundAddress } from "./reads";
import {
  CRYPTO_POOL,
  ENTER_DISCRIMINATOR,
  GAME_POOLS,
  IDX,
  MINT,
  PROGRAM_ID,
  RELAY_POOLS,
} from "./deployment";

const SYSTEM_PROGRAM = address("11111111111111111111111111111111");
const DEFAULT_PUBKEY = SYSTEM_PROGRAM; // 32 zero bytes, the program's "no poster"
/** Phantom may add Lighthouse assertion instructions when it signs. */
export const LIGHTHOUSE_PROGRAM = address("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
export const MAX_LIGHTHOUSE_IXS = 4;
// Lighthouse's instruction enum (programs/lighthouse/src/instruction.rs, a u8): 0 MemoryWrite and
// 1 MemoryClose create or close accounts; 2..17 are read-only Assert* checks. Only those pass.
const LIGHTHOUSE_ASSERT_MIN = 2;
const LIGHTHOUSE_ASSERT_MAX = 17;
/** enter(picks: u8, poster: Pubkey): 8-byte discriminator + 1 + 32. */
export const ENTER_DATA_LEN = 8 + 1 + 32;
/** Same small priority fee as ops/lib.mjs priority(). */
export const PRIORITY_MICRO_LAMPORTS = 20_000n;
// Caps on what a player-built transaction may make the relayer pay. ops/server.mjs let any
// compute-budget instruction through, so one ticket could carry a huge priority fee.
export const MAX_CU_PRICE = 200_000n;
export const MAX_CU_LIMIT = 400_000;

/** Ticket PDA, remembered per isolate (a player re-preparing the same ticket after a retry). */
const ticketAddress = memoAsync(2_000, (key: string) => {
  const [round, owner, picks] = key.split(":");
  return ticketPda(PROGRAM_ID, round as Address, owner as Address, Number(picks));
});

export interface PrepareInput {
  /** Defaults to the main pool; others must be in GAME_POOLS (the route checks). */
  pool?: Address;
  owner: Address;
  roundId: number;
  picks: number;
  poster?: Address | null;
}

export function enterInstruction(a: {
  pool: Address;
  round: Address;
  ticket: Address;
  owner: Address;
  payer: Address;
  ownerToken: Address;
  vault: Address;
  picks: number;
  poster: Address;
}): Instruction {
  const data = new Uint8Array(ENTER_DATA_LEN);
  data.set(ENTER_DISCRIMINATOR, 0);
  data[8] = a.picks;
  data.set(getAddressEncoder().encode(a.poster), 9);
  return {
    programAddress: PROGRAM_ID,
    accounts: [
      { address: a.pool, role: AccountRole.READONLY },
      { address: a.round, role: AccountRole.WRITABLE },
      { address: a.ticket, role: AccountRole.WRITABLE },
      { address: a.owner, role: AccountRole.READONLY_SIGNER },
      { address: a.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: a.ownerToken, role: AccountRole.WRITABLE },
      { address: a.vault, role: AccountRole.WRITABLE },
      { address: MINT, role: AccountRole.READONLY },
      { address: TOKEN_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
    ],
    data,
  };
}

/** Unsigned legacy `enter` transaction (base64 wire format) with `relayer` as fee payer. */
export async function prepareTicketTx(
  input: PrepareInput,
  relayer: Address,
  blockhash: { blockhash: Blockhash; lastValidBlockHeight: bigint },
): Promise<string> {
  const pool = input.pool ?? CRYPTO_POOL;
  const vault = GAME_POOLS.get(pool);
  if (!vault) throw new ApiException("not_found", "No such vault");
  const round = await roundAddress(pool, input.roundId);
  const ix = enterInstruction({
    pool,
    round,
    ticket: await ticketAddress(`${round}:${input.owner}:${input.picks}`),
    owner: input.owner,
    payer: relayer,
    ownerToken: await ownerTokenAccount(input.owner),
    vault,
    picks: input.picks,
    poster: input.poster ?? DEFAULT_PUBKEY,
  });
  const message = pipe(
    createTransactionMessage({ version: "legacy" }),
    (m) => setTransactionMessageFeePayer(relayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) =>
      appendTransactionMessageInstructions(
        [getSetComputeUnitPriceInstruction({ microLamports: PRIORITY_MICRO_LAMPORTS }), ix],
        m,
      ),
  );
  return getBase64EncodedWireTransaction(compileTransaction(message));
}

const u32 = (d: ReadonlyUint8Array, at: number) =>
  new DataView(d.buffer, d.byteOffset, d.byteLength).getUint32(at, true);
const u64 = (d: ReadonlyUint8Array, at: number) =>
  new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(at, true);

/** Only SetComputeUnitLimit (2) and SetComputeUnitPrice (3), within the caps. */
export function computeBudgetProblem(data: ReadonlyUint8Array | undefined): string | null {
  if (!data || data.length === 0) return "bad compute-budget instruction";
  if (data[0] === 2 && data.length === 5) {
    return u32(data, 1) <= MAX_CU_LIMIT ? null : "compute limit too high";
  }
  if (data[0] === 3 && data.length === 9) {
    return u64(data, 1) <= MAX_CU_PRICE ? null : "priority fee too high";
  }
  return "only compute-unit price and limit instructions are allowed";
}

/** Only legacy messages are relayed (no lookup tables that could hide accounts). */
export type LegacyMessage = Extract<CompiledTransactionMessage, { version: "legacy" }>;

export interface RelayCheck {
  problem: string | null;
  owner?: Address;
  pool?: Address;
  round?: Address;
  ticket?: Address;
  picks?: number;
}

/**
 * Accept only: optional compute-budget instructions (capped), optional Lighthouse assertions that
 * never touch the relayer, and exactly one Safecrack `enter` where the relayer is the fee payer and
 * the `payer` account and appears nowhere else. Same rules as ops/server.mjs checkRelayTx, plus the
 * caps and the Lighthouse allowance.
 */
export function checkRelayTx(
  msg: LegacyMessage,
  relayer: Address,
  pools: ReadonlySet<string> = RELAY_POOLS,
): RelayCheck {
  const keys = msg.staticAccounts;
  if (keys[0] !== relayer) return { problem: "fee payer must be the relayer" };
  const relayerIdx = 0;
  const enters: { accounts: Address[]; data: ReadonlyUint8Array }[] = [];
  let lighthouse = 0;
  for (const ix of msg.instructions) {
    const program = keys[ix.programAddressIndex];
    const indices = ix.accountIndices ?? [];
    if (program === COMPUTE_BUDGET_PROGRAM_ADDRESS) {
      const problem = computeBudgetProblem(ix.data);
      if (problem) return { problem };
      continue;
    }
    if (program === LIGHTHOUSE_PROGRAM) {
      if (indices.includes(relayerIdx)) return { problem: "relayer used outside payer" };
      const kind = ix.data?.[0];
      if (kind === undefined || kind < LIGHTHOUSE_ASSERT_MIN || kind > LIGHTHOUSE_ASSERT_MAX) {
        return { problem: "only Lighthouse assertions are allowed" };
      }
      if (++lighthouse > MAX_LIGHTHOUSE_IXS) return { problem: "too many assertion instructions" };
      continue;
    }
    if (program !== PROGRAM_ID) return { problem: "only Safecrack instructions are relayed" };
    const data = ix.data ?? new Uint8Array();
    if (data.length < 8 || ENTER_DISCRIMINATOR.some((b, i) => data[i] !== b)) {
      return { problem: "only tickets are relayed" };
    }
    enters.push({ accounts: indices.map((i) => keys[i] as Address), data });
  }
  const enter = enters[0];
  if (enters.length !== 1 || !enter) return { problem: "exactly one ticket per transaction" };
  const a = enter.accounts;
  if (
    enter.data.length !== ENTER_DATA_LEN ||
    a.length <= IDX.system_program ||
    a.some((k) => k === undefined)
  ) {
    return { problem: "malformed ticket instruction" };
  }
  if (!pools.has(a[IDX.pool] as string)) return { problem: "unknown pool" };
  if (a[IDX.payer] !== relayer) return { problem: "payer must be the relayer" };
  if (a.some((k, i) => i !== IDX.payer && k === relayer))
    return { problem: "relayer used outside payer" };
  if (a[IDX.owner] === relayer) return { problem: "bad owner" };
  return {
    problem: null,
    owner: a[IDX.owner],
    pool: a[IDX.pool],
    round: a[IDX.round],
    ticket: a[IDX.ticket],
    picks: enter.data[8],
  };
}

export function decodeWireTransaction(b64: string): {
  tx: Transaction;
  message: LegacyMessage;
} {
  try {
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(b64));
    const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if (message.version !== "legacy") throw new Error("versioned");
    return { tx, message: message as LegacyMessage };
  } catch {
    throw new ApiException("bad_request", "not a legacy transaction");
  }
}

/**
 * Check every signature except the relayer's (the ticket owner's) before spending anything on the
 * request, so unsigned transactions naming someone else can't use up that wallet's relay quota.
 */
export async function verifyPlayerSignatures(tx: Transaction, relayer: Address): Promise<void> {
  for (const [addr, sig] of Object.entries(tx.signatures)) {
    if (addr === relayer) continue;
    const ok =
      sig !== null &&
      (await verifySignature(await getPublicKeyFromAddress(addr as Address), sig, tx.messageBytes));
    if (!ok) throw new ApiException("bad_request", "missing ticket owner signature");
  }
}

/** Co-sign as fee payer. Call verifyPlayerSignatures first. */
export async function cosign(tx: Transaction, hot: KeyPairSigner): Promise<Transaction> {
  return partiallySignTransaction([hot.keyPair], tx);
}
