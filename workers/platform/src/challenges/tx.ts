// Owned by workstream: head-to-head. Duel transactions: builders for the five instructions and
// the relay check (docs/research/duel-transaction-flows.md). Same shape as lib/game/tickets.ts:
// legacy messages only, the relayer is fee payer, and a relayed message is accepted only if it is
// exactly one duel instruction with the relayer in no role beyond paying rent or receiving it.
import { duelEscrowPda } from "@safecrack/shared/pdas";
import {
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  getSetComputeUnitPriceInstruction,
} from "@solana-program/compute-budget";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import {
  AccountRole,
  type Address,
  appendTransactionMessageInstructions,
  type Blockhash,
  compileTransaction,
  createTransactionMessage,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  type Instruction,
  pipe,
  type ReadonlyUint8Array,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import { MINT, PROGRAM_ID } from "../lib/game/deployment";
import {
  computeBudgetProblem,
  LIGHTHOUSE_PROGRAM,
  type LegacyMessage,
  MAX_LIGHTHOUSE_IXS,
  PRIORITY_MICRO_LAMPORTS,
} from "../lib/game/tickets";

const SYSTEM_PROGRAM = "11111111111111111111111111111111" as Address;
const NO_KEY = SYSTEM_PROGRAM;

/** Instruction discriminators (idl/safecrack.json; test/challenges-tx.test.ts checks them). */
export const DISC = {
  create: [49, 28, 93, 11, 75, 242, 69, 165],
  accept: [80, 52, 90, 135, 172, 221, 175, 102],
  link: [61, 105, 237, 193, 255, 87, 146, 93],
  cancel: [83, 124, 224, 237, 235, 44, 38, 57],
  settle: [148, 90, 251, 130, 217, 144, 190, 239],
} as const;
export type DuelStep = keyof typeof DISC;

const { READONLY, WRITABLE, READONLY_SIGNER, WRITABLE_SIGNER } = AccountRole;
const acc = (address: Address, role: AccountRole) => ({ address, role });
const disc = (step: DuelStep, rest: Uint8Array = new Uint8Array()) => {
  const out = new Uint8Array(8 + rest.length);
  out.set(DISC[step], 0);
  out.set(rest, 8);
  return out;
};
const ix = (accounts: ReturnType<typeof acc>[], data: Uint8Array): Instruction => ({
  programAddress: PROGRAM_ID,
  accounts,
  data,
});

export function createDuelIx(a: {
  pool: Address;
  round: Address;
  duel: Address;
  escrow: Address;
  challenger: Address;
  payer: Address;
  challengerToken: Address;
  duelId: bigint;
  stake: bigint;
  /** NO_KEY (the system program id) for an open challenge. */
  opponent: Address | null;
}): Instruction {
  const data = new Uint8Array(16 + 32);
  const dv = new DataView(data.buffer);
  dv.setBigUint64(0, a.duelId, true);
  dv.setBigUint64(8, a.stake, true);
  data.set(getAddressEncoder().encode(a.opponent ?? NO_KEY), 16);
  return ix(
    [
      acc(a.pool, READONLY),
      acc(a.round, READONLY),
      acc(a.duel, WRITABLE),
      acc(a.escrow, WRITABLE),
      acc(a.challenger, READONLY_SIGNER),
      acc(a.payer, WRITABLE_SIGNER),
      acc(a.challengerToken, WRITABLE),
      acc(MINT, READONLY),
      acc(TOKEN_PROGRAM_ADDRESS, READONLY),
      acc(SYSTEM_PROGRAM, READONLY),
    ],
    disc("create", data),
  );
}

export const acceptDuelIx = (a: {
  duel: Address;
  escrow: Address;
  opponent: Address;
  opponentToken: Address;
}): Instruction =>
  ix(
    [
      acc(a.duel, WRITABLE),
      acc(a.escrow, WRITABLE),
      acc(a.opponent, READONLY_SIGNER),
      acc(a.opponentToken, WRITABLE),
      acc(MINT, READONLY),
      acc(TOKEN_PROGRAM_ADDRESS, READONLY),
    ],
    disc("accept"),
  );

export const linkDuelIx = (a: {
  duel: Address;
  round: Address;
  ticket: Address;
  player: Address;
}): Instruction =>
  ix(
    [
      acc(a.duel, WRITABLE),
      acc(a.round, READONLY),
      acc(a.ticket, READONLY),
      acc(a.player, READONLY_SIGNER),
    ],
    disc("link"),
  );

export const cancelDuelIx = (a: {
  duel: Address;
  escrow: Address;
  rentPayer: Address;
  challengerToken: Address;
  authority: Address;
}): Instruction =>
  ix(
    [
      acc(a.duel, WRITABLE),
      acc(a.escrow, WRITABLE),
      acc(a.rentPayer, WRITABLE),
      acc(a.challengerToken, WRITABLE),
      acc(MINT, READONLY),
      acc(a.authority, READONLY_SIGNER),
      acc(TOKEN_PROGRAM_ADDRESS, READONLY),
    ],
    disc("cancel"),
  );

export const settleDuelIx = (a: {
  duel: Address;
  round: Address;
  escrow: Address;
  rentPayer: Address;
  challengerToken: Address;
  opponentToken: Address;
}): Instruction =>
  ix(
    [
      acc(a.duel, WRITABLE),
      acc(a.round, READONLY),
      acc(a.escrow, WRITABLE),
      acc(a.rentPayer, WRITABLE),
      acc(a.challengerToken, WRITABLE),
      acc(a.opponentToken, WRITABLE),
      acc(MINT, READONLY),
      acc(TOKEN_PROGRAM_ADDRESS, READONLY),
    ],
    disc("settle"),
  );

export const escrowOf = (duel: Address) => duelEscrowPda(PROGRAM_ID, duel);

/** Unsigned legacy transaction (base64 wire format) with `relayer` as fee payer. */
export function duelTx(
  instruction: Instruction,
  relayer: Address,
  blockhash: { blockhash: Blockhash; lastValidBlockHeight: bigint },
): string {
  const message = pipe(
    createTransactionMessage({ version: "legacy" }),
    (m) => setTransactionMessageFeePayer(relayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) =>
      appendTransactionMessageInstructions(
        [
          getSetComputeUnitPriceInstruction({ microLamports: PRIORITY_MICRO_LAMPORTS }),
          instruction,
        ],
        m,
      ),
  );
  return getBase64EncodedWireTransaction(compileTransaction(message));
}

export interface DuelRelayCheck {
  problem: string | null;
  step?: Exclude<DuelStep, "settle">;
  /** The wallet that signs this step (the one whose funds or choice it moves). */
  player?: Address;
  duel?: Address;
  pool?: Address;
  round?: Address;
}

/** Account positions per step: who signs, the duel, and the only slot the relayer may fill. */
const SHAPE: Record<
  Exclude<DuelStep, "settle">,
  { accounts: number; player: number; duel: number; relayerAt: number | null; dataLen: number }
> = {
  create: { accounts: 10, player: 4, duel: 2, relayerAt: 5, dataLen: 8 + 8 + 8 + 32 },
  accept: { accounts: 6, player: 2, duel: 0, relayerAt: null, dataLen: 8 },
  link: { accounts: 4, player: 3, duel: 0, relayerAt: null, dataLen: 8 },
  cancel: { accounts: 7, player: 5, duel: 0, relayerAt: 2, dataLen: 8 },
};

const stepOf = (data: ReadonlyUint8Array): Exclude<DuelStep, "settle"> | null => {
  for (const [name, d] of Object.entries(DISC)) {
    if (name !== "settle" && d.every((b, i) => data[i] === b)) {
      return name as Exclude<DuelStep, "settle">;
    }
  }
  return null;
};

/**
 * Accept only: capped compute-budget instructions, Lighthouse assertions that never touch the
 * relayer, and exactly one create, accept, link or cancel duel instruction signed by the player.
 * `settle_duel` is never relayed from a client: it needs no signature, so the Worker sends it.
 * For `create` the relayer is the rent `payer`; for `cancel` it is the account that gets the rent
 * back. In every other position the relayer must not appear.
 */
export function checkDuelRelayTx(
  msg: LegacyMessage,
  relayer: Address,
  pools: ReadonlySet<string>,
): DuelRelayCheck {
  const keys = msg.staticAccounts;
  if (keys[0] !== relayer) return { problem: "fee payer must be the relayer" };
  const found: { accounts: Address[]; data: ReadonlyUint8Array }[] = [];
  let lighthouse = 0;
  for (const i of msg.instructions) {
    const program = keys[i.programAddressIndex];
    const indices = i.accountIndices ?? [];
    if (program === COMPUTE_BUDGET_PROGRAM_ADDRESS) {
      const problem = computeBudgetProblem(i.data);
      if (problem) return { problem };
      continue;
    }
    if (program === LIGHTHOUSE_PROGRAM) {
      if (indices.includes(0)) return { problem: "relayer used outside payer" };
      const kind = i.data?.[0];
      if (kind === undefined || kind < 2 || kind > 17) {
        return { problem: "only Lighthouse assertions are allowed" };
      }
      if (++lighthouse > MAX_LIGHTHOUSE_IXS) return { problem: "too many assertion instructions" };
      continue;
    }
    if (program !== PROGRAM_ID) return { problem: "only Safecrack instructions are relayed" };
    found.push({
      accounts: indices.map((n) => keys[n] as Address),
      data: i.data ?? new Uint8Array(),
    });
  }
  const one = found[0];
  if (found.length !== 1 || !one)
    return { problem: "exactly one duel instruction per transaction" };
  const step = one.data.length >= 8 ? stepOf(one.data) : null;
  if (!step) return { problem: "only duel steps are relayed" };
  const shape = SHAPE[step];
  const a = one.accounts;
  if (one.data.length !== shape.dataLen || a.length !== shape.accounts || a.some((k) => !k)) {
    return { problem: "malformed duel instruction" };
  }
  const strays = a.some((k, i) => k === relayer && i !== shape.relayerAt);
  if (strays) return { problem: "relayer used outside its slot" };
  if (shape.relayerAt !== null && a[shape.relayerAt] !== relayer) {
    return { problem: "the relayer must be the rent account" };
  }
  const player = a[shape.player] as Address;
  if (player === relayer) return { problem: "bad player" };
  if (step === "create" && !pools.has(a[0] as string)) return { problem: "unknown pool" };
  return {
    problem: null,
    step,
    player,
    duel: a[shape.duel],
    pool: step === "create" ? a[0] : undefined,
    round: step === "create" ? a[1] : undefined,
  };
}
