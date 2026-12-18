// The five instructions the crank sends, built without Anchor. Discriminators come from idl/safecrack.json,
// argument bytes are Borsh (little-endian), and account order and flags follow the IDL. The golden test
// (test/instructions.test.ts) compares every byte and flag with what Anchor builds in ops/crank.mjs.
import { roundPda } from "@safecrack/shared/pdas";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import {
  AccountRole,
  type Address,
  address,
  getI64Encoder,
  getU8Encoder,
  getU64Encoder,
  type Instruction,
  type ReadonlyUint8Array,
} from "@solana/kit";
import idl from "../../../../idl/safecrack.json";

export const PROGRAM: Address = address(idl.address);
export const SYSTEM_PROGRAM: Address = address("11111111111111111111111111111111");
export const ATA_PROGRAM: Address = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

const discriminator = (name: string): Uint8Array => {
  const ix = idl.instructions.find((i) => i.name === name);
  if (!ix) throw new Error(`idl: no instruction ${name}`);
  return Uint8Array.from(ix.discriminator);
};
const DISC = {
  open_round: discriminator("open_round"),
  record_price: discriminator("record_price"),
  settle: discriminator("settle"),
  void_round: discriminator("void_round"),
  claim: discriminator("claim"),
};

function bytes(...parts: ReadonlyUint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const W = AccountRole.WRITABLE;
const R = AccountRole.READONLY;
const WS = AccountRole.WRITABLE_SIGNER;
const RS = AccountRole.READONLY_SIGNER;
const meta = (a: Address | string, role: AccountRole) => ({ address: a as Address, role });
/** Anchor marks an omitted optional account by passing the program id itself, read-only. */
const optional = (a: Address | string | null | undefined, role: AccountRole) =>
  a ? meta(a, role) : meta(PROGRAM, R);

/** `open_round(round_id, 0, 0)`: lock and end times 0 mean "from the pool's schedule". */
export async function openRound(a: {
  pool: Address | string;
  roundId: number | bigint;
  payer: Address | string;
  authority: Address | string;
}): Promise<Instruction> {
  return {
    programAddress: PROGRAM,
    accounts: [
      meta(a.pool, W),
      meta(await roundPda(PROGRAM, a.pool as Address, a.roundId), W),
      meta(a.payer, WS),
      meta(a.authority, RS),
      meta(SYSTEM_PROGRAM, R),
    ],
    data: bytes(
      DISC.open_round,
      getU64Encoder().encode(a.roundId),
      getI64Encoder().encode(0),
      getI64Encoder().encode(0),
    ),
  };
}

/** `record_price(phase)`: 0 = start (at lock), 1 = end. `feed1` is null for one-feed pools. */
export function recordPrice(a: {
  pool: Address | string;
  round: Address | string;
  phase: 0 | 1;
  feed0: Address | string;
  feed1?: Address | string | null;
}): Instruction {
  return {
    programAddress: PROGRAM,
    accounts: [meta(a.pool, R), meta(a.round, W), meta(a.feed0, R), optional(a.feed1, R)],
    data: bytes(DISC.record_price, getU8Encoder().encode(a.phase)),
  };
}

export function settle(a: { pool: Address | string; round: Address | string }): Instruction {
  return {
    programAddress: PROGRAM,
    accounts: [meta(a.pool, W), meta(a.round, W)],
    data: DISC.settle,
  };
}

export function voidRound(a: {
  pool: Address | string;
  round: Address | string;
  authority: Address | string;
}): Instruction {
  return {
    programAddress: PROGRAM,
    accounts: [meta(a.pool, W), meta(a.round, W), meta(a.authority, RS)],
    data: DISC.void_round,
  };
}

export function claim(a: {
  pool: Address | string;
  round: Address | string;
  ticket: Address | string;
  rentPayer: Address | string;
  vault: Address | string;
  mint: Address | string;
  ownerToken: Address | string;
  posterToken?: Address | string | null;
}): Instruction {
  return {
    programAddress: PROGRAM,
    accounts: [
      meta(a.pool, R),
      meta(a.round, R),
      meta(a.ticket, W),
      meta(a.rentPayer, W),
      meta(a.vault, W),
      meta(a.mint, R),
      meta(a.ownerToken, W),
      optional(a.posterToken, W),
      meta(TOKEN_PROGRAM_ADDRESS, R),
    ],
    data: DISC.claim,
  };
}

/** Associated token account of `owner` for `mint` (owners off the curve are fine). */
export async function ataOf(owner: Address | string, mint: Address | string): Promise<Address> {
  const [ata] = await findAssociatedTokenPda({
    owner: owner as Address,
    mint: mint as Address,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
  });
  return ata;
}

/** `CreateIdempotent` of the associated token program: a poster's account may not exist yet. */
export function createAtaIdempotent(a: {
  payer: Address | string;
  ata: Address | string;
  owner: Address | string;
  mint: Address | string;
}): Instruction {
  return {
    programAddress: ATA_PROGRAM,
    accounts: [
      meta(a.payer, WS),
      meta(a.ata, W),
      meta(a.owner, R),
      meta(a.mint, R),
      meta(SYSTEM_PROGRAM, R),
      meta(TOKEN_PROGRAM_ADDRESS, R),
    ],
    data: Uint8Array.of(1),
  };
}
