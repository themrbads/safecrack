// @vitest-environment node
// (web3.js checks `instanceof Uint8Array`, which fails across jsdom's realm.)
import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { burnerSignMessage } from "./burner";
import { makeLink, verifyLink } from "./link";

describe("burner link", () => {
  const burner = Keypair.generate();
  const wallet = Keypair.generate();
  const make = (signWallet = async (m: Uint8Array) => burnerSignMessage(wallet, m)) =>
    makeLink(burner.publicKey.toBase58(), wallet.publicKey.toBase58(), (m) => burnerSignMessage(burner, m), signWallet, 0);

  it("holds when both keys signed the statement", async () => {
    const link = await make();
    expect(verifyLink(link)).toBe(true);
    expect(verifyLink({ ...link, wallet: burner.publicKey.toBase58() })).toBe(false);
    expect(verifyLink({ ...link, at: 1 })).toBe(false);
  });

  it("refuses a wallet signature from another key", async () => {
    const other = Keypair.generate();
    await expect(make(async (m) => burnerSignMessage(other, m))).rejects.toThrow(/didn't check out/);
  });
});
