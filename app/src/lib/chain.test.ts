// @vitest-environment node
// (web3.js checks `instanceof Uint8Array`, which fails across jsdom's realm.)
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { LIGHTHOUSE, signedProblem } from "./chain";

vi.mock("./api", () => ({ call: vi.fn() })); // reads location at import, absent in node

const program = new PublicKey("67nwVm5dXGVisTGkMoNLTa1wNu8uPeciFGuCe8mF7S9n");
const relayer = Keypair.generate();
const owner = Keypair.generate();

function asked() {
  const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: "11111111111111111111111111111111" });
  tx.add(
    new TransactionInstruction({
      programId: program,
      keys: [
        { pubkey: owner.publicKey, isSigner: true, isWritable: true },
        { pubkey: relayer.publicKey, isSigner: true, isWritable: true },
      ],
      data: Buffer.from([1, 2, 3, 0b10101, 42]),
    }),
  );
  return tx;
}
const copy = (tx: Transaction) => Transaction.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
const signed = (tx: Transaction) => {
  tx.partialSign(owner);
  return tx;
};

describe("signedProblem", () => {
  it("accepts the transaction we asked for, signed by the owner", () => {
    const a = asked();
    expect(signedProblem(a, signed(copy(a)), owner.publicKey.toBase58())).toBeNull();
  });
  it("accepts extra Lighthouse checks (Phantom adds them)", () => {
    const a = asked();
    const b = copy(a);
    b.add(new TransactionInstruction({ programId: new PublicKey(LIGHTHOUSE), keys: [], data: Buffer.from([9]) }));
    expect(signedProblem(a, signed(b), owner.publicKey.toBase58())).toBeNull();
  });
  it("refuses any other added instruction", () => {
    const a = asked();
    const b = copy(a);
    b.add(new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.from([9]) }));
    expect(signedProblem(a, signed(b), owner.publicKey.toBase58())).toMatch(/changed the ticket/);
  });
  it("refuses a changed fee payer and a missing signature", () => {
    const a = asked();
    const b = copy(a);
    b.feePayer = owner.publicKey;
    expect(signedProblem(a, b, owner.publicKey.toBase58())).toMatch(/who pays the fee/);
    expect(signedProblem(a, copy(a), owner.publicKey.toBase58())).toMatch(/didn't sign/);
  });
});
