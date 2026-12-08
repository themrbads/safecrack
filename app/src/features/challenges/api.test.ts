// @vitest-environment node
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { PROGRAM_ID } from "../../lib/program";
import { duelPreparedProblem, HttpError, untilVisible } from "./api";

vi.mock("../../lib/api", () => ({ API: "http://x/api/v1/game", errorText: () => "e" }));
vi.mock("../../lib/auth", () => ({ accountBase: () => "http://x/api/v1", currentAccount: vi.fn() }));
vi.mock("../../lib/chain", () => ({ signedProblem: vi.fn() }));

const me = Keypair.generate();
const key = () => Keypair.generate().publicKey;
const duelIx = (signer: PublicKey | null, programId = new PublicKey(PROGRAM_ID)) =>
  new TransactionInstruction({
    programId,
    keys: [
      { pubkey: key(), isSigner: false, isWritable: true },
      ...(signer ? [{ pubkey: signer, isSigner: true, isWritable: false }] : []),
    ],
    data: Buffer.from([1, 2, 3]),
  });

describe("duelPreparedProblem", () => {
  it("accepts one Safecrack instruction that this wallet signs", () => {
    expect(duelPreparedProblem(new Transaction().add(duelIx(me.publicKey)), me.publicKey.toBase58())).toBeNull();
  });
  it("refuses another program, a missing signer and a second instruction", () => {
    const owner = me.publicKey.toBase58();
    const transfer = SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: key(), lamports: 1 });
    expect(duelPreparedProblem(new Transaction().add(transfer), owner)).toMatch(/isn't a duel step/);
    expect(duelPreparedProblem(new Transaction().add(duelIx(key())), owner)).toMatch(/another wallet/);
    expect(duelPreparedProblem(new Transaction().add(duelIx(me.publicKey), transfer), owner)).toMatch(/isn't a duel step/);
  });
});

describe("untilVisible", () => {
  it("retries a 409 until it works", async () => {
    const fn = vi.fn().mockRejectedValueOnce(new HttpError("wait", 409)).mockResolvedValue("ok");
    await expect(untilVisible(fn, { waitMs: 1 })).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });
  it("gives up after the tries, and never retries another error", async () => {
    const always = vi.fn().mockRejectedValue(new HttpError("wait", 409));
    await expect(untilVisible(always, { tries: 3, waitMs: 1 })).rejects.toThrow("wait");
    expect(always).toHaveBeenCalledTimes(3);
    const other = vi.fn().mockRejectedValue(new HttpError("no", 400));
    await expect(untilVisible(other, { waitMs: 1 })).rejects.toThrow("no");
    expect(other).toHaveBeenCalledTimes(1);
  });
});
