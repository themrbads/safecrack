// @vitest-environment node
// (web3.js checks `instanceof Uint8Array`, which fails across jsdom's realm.)
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { LIGHTHOUSE, preparedProblem, signedProblem } from "./chain";
import { ENTER_DISCRIMINATOR, PROGRAM_ID } from "./program";

vi.mock("./api", () => ({ call: vi.fn() })); // reads location at import, absent in node

const relayer = Keypair.generate();
const owner = Keypair.generate();
const OWNER = owner.publicKey.toBase58();
const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const key = () => Keypair.generate().publicKey;

/** An `enter` for picks 0b10101 the way the server builds it: pool, round, ticket, owner, payer, ... */
function enter({ programId = new PublicKey(PROGRAM_ID), picks = 0b10101, ownerWritable = false } = {}) {
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: key(), isSigner: false, isWritable: false },
      { pubkey: key(), isSigner: false, isWritable: true },
      { pubkey: key(), isSigner: false, isWritable: true },
      { pubkey: owner.publicKey, isSigner: true, isWritable: ownerWritable },
      { pubkey: relayer.publicKey, isSigner: true, isWritable: true },
      { pubkey: key(), isSigner: false, isWritable: true },
    ],
    data: Buffer.from([...ENTER_DISCRIMINATOR, picks, ...new Uint8Array(32)]),
  });
}
function asked(ix = enter()) {
  const tx = new Transaction({ feePayer: relayer.publicKey, recentBlockhash: "11111111111111111111111111111111" });
  return tx.add(ix);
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

describe("preparedProblem", () => {
  it("accepts a ticket for these calls, paid for by the relayer", () => {
    expect(preparedProblem(asked(), OWNER, 0b10101)).toBeNull();
  });
  it("in a special vault, refuses a ticket that enters any other pool", () => {
    const ix = enter();
    const pool = ix.keys[0]!.pubkey.toBase58();
    expect(preparedProblem(asked(ix), OWNER, 0b10101, null, pool)).toBeNull();
    expect(preparedProblem(asked(enter()), OWNER, 0b10101, null, pool)).toMatch(/unexpected transaction/);
  });
  it("ignores whatever program the server claims and refuses any other program", () => {
    // A server reached through ?api= says programId is the Token or System program.
    const token = new TransactionInstruction({
      programId: TOKEN_PROGRAM,
      keys: [{ pubkey: owner.publicKey, isSigner: true, isWritable: true }],
      data: Buffer.from([3]),
    });
    expect(preparedProblem(asked(token), OWNER, 0b10101)).toMatch(/unexpected transaction/);
    const send = SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: key(), lamports: 1 });
    expect(preparedProblem(asked(send), OWNER, 0b10101)).toMatch(/unexpected transaction/);
    expect(preparedProblem(asked(enter({ programId: TOKEN_PROGRAM })), OWNER, 0b10101)).toMatch(/unexpected transaction/);
    expect(preparedProblem(asked().add(send), OWNER, 0b10101)).toMatch(/unexpected transaction/);
  });
  it("refuses other calls, the owner paying the fee, or the owner writable", () => {
    expect(preparedProblem(asked(), OWNER, 0b00001)).not.toBeNull();
    const selfPaid = asked();
    selfPaid.feePayer = owner.publicKey;
    expect(preparedProblem(selfPaid, OWNER, 0b10101)).not.toBeNull();
    expect(preparedProblem(asked(enter({ ownerWritable: true })), OWNER, 0b10101)).not.toBeNull();
    expect(preparedProblem(asked().add(enter()), OWNER, 0b10101)).not.toBeNull();
  });
});
