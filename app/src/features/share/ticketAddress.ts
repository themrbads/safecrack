import { PublicKey } from "@solana/web3.js";

const utf8 = (s: string) => new TextEncoder().encode(s);

/** The Ticket account address (seeds as in programs/safecrack and packages/shared/src/pdas.ts). */
export function ticketAddress(programId: string, pool: string, roundId: number, owner: string, picks: number): string {
  const program = new PublicKey(programId);
  const id = new Uint8Array(8);
  new DataView(id.buffer).setBigUint64(0, BigInt(roundId), true);
  const [round] = PublicKey.findProgramAddressSync([utf8("round"), new PublicKey(pool).toBytes(), id], program);
  const [ticket] = PublicKey.findProgramAddressSync(
    [utf8("ticket"), round.toBytes(), new PublicKey(owner).toBytes(), Uint8Array.of(picks)],
    program,
  );
  return ticket.toBase58();
}
