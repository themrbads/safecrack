/** Program-derived addresses of the Safecrack program (seeds from programs/safecrack). */
import {
  type Address,
  getAddressEncoder,
  getProgramDerivedAddress,
  getU16Encoder,
  getU64Encoder,
  type ReadonlyUint8Array,
} from "@solana/kit";

const addr = (a: Address) => getAddressEncoder().encode(a);

async function pda(programAddress: Address, seeds: (string | ReadonlyUint8Array)[]) {
  const [address] = await getProgramDerivedAddress({ programAddress, seeds });
  return address;
}

export const poolPda = (program: Address, creator: Address, poolId: number) =>
  pda(program, ["pool", addr(creator), getU16Encoder().encode(poolId)]);

export const vaultPda = (program: Address, pool: Address) => pda(program, ["vault", addr(pool)]);

export const roundPda = (program: Address, pool: Address, id: number | bigint) =>
  pda(program, ["round", addr(pool), getU64Encoder().encode(id)]);

export const ticketPda = (program: Address, round: Address, owner: Address, picks: number) =>
  pda(program, ["ticket", addr(round), addr(owner), Uint8Array.of(picks)]);

/** A duel escrow's Duel account: ["duel", round, challenger, duel_id u64 le] (state.rs DUEL_SEED). */
export const duelPda = (program: Address, round: Address, challenger: Address, duelId: bigint) =>
  pda(program, ["duel", addr(round), addr(challenger), getU64Encoder().encode(duelId)]);

/** The token escrow of a Duel: ["duel_escrow", duel]. */
export const duelEscrowPda = (program: Address, duel: Address) =>
  pda(program, ["duel_escrow", addr(duel)]);
