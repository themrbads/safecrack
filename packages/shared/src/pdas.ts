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
