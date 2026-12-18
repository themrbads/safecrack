// Relay tamper tests (F17.4.08 and 10) on top of the ones in game.test.ts: a ticket that calls
// the wrong program, a fee-payer drain, an instruction added after the owner signed, and a signed
// ticket replayed over and over. The relayer signs only what checkRelayTx lets through.
import { getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import { AccountRole, address, type Instruction, partiallySignTransaction } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { RELAY_PER_MINUTE } from "../../src/routes/game";
import { api, errorOf, newWallet, randomAddress } from "../helpers";
import { buildTx, chainMock, hot, ticketIx, useHotKey, wire } from "./helpers";

describe("relay tampering", () => {
  useHotKey();

  const relay = (tx: Parameters<typeof wire>[0], ip: string) =>
    api("/api/v1/game/relay", { body: { tx: wire(tx) }, headers: { "cf-connecting-ip": ip } });

  async function refused(
    ixs: Instruction[],
    signers: Awaited<ReturnType<typeof newWallet>>[],
    ip: string,
  ) {
    const { sent } = chainMock();
    const tx = signers.length
      ? await partiallySignTransaction(
          signers.map((s) => s.keyPair),
          buildTx(ixs),
        )
      : buildTx(ixs);
    const res = await relay(tx, ip);
    expect(res.status).toBe(400);
    expect(sent).toHaveLength(0); // nothing was co-signed or sent
    return (await errorOf(res)).message;
  }

  it("refuses an instruction for a program that isn't Safecrack, even with the ticket's own bytes", async () => {
    const owner = await newWallet();
    const real = await ticketIx(owner.address);
    const wrongProgram: Instruction = { ...real, programAddress: address(randomAddress()) };
    expect(await refused([wrongProgram], [owner], "10.50.0.1")).toBe(
      "only Safecrack instructions are relayed",
    );
  });

  it("refuses a transfer that would drain the relayer, before or after the ticket", async () => {
    const owner = await newWallet();
    const drain: Instruction = {
      programAddress: address("11111111111111111111111111111111"),
      accounts: [
        { address: hot.address, role: AccountRole.WRITABLE_SIGNER },
        { address: owner.address, role: AccountRole.WRITABLE },
      ],
      data: new Uint8Array([2, 0, 0, 0, 0, 202, 154, 59, 0, 0, 0, 0]),
    };
    const ticket = await ticketIx(owner.address);
    expect(await refused([drain, ticket], [owner], "10.50.0.2")).toBe(
      "only Safecrack instructions are relayed",
    );
    expect(await refused([ticket, drain], [owner], "10.50.0.3")).toBe(
      "only Safecrack instructions are relayed",
    );
  });

  it("an instruction added after the owner signed breaks the owner's signature", async () => {
    chainMock();
    const owner = await newWallet();
    const ticket = await ticketIx(owner.address);
    const signed = await partiallySignTransaction([owner.keyPair], buildTx([ticket]));
    // Rebuild with an extra compute-budget instruction but reuse the owner's old signature.
    const extra = buildTx([getSetComputeUnitPriceInstruction({ microLamports: 10n }), ticket]);
    const forged = {
      ...extra,
      signatures: { ...extra.signatures, [owner.address]: signed.signatures[owner.address] },
    };
    const res = await relay(forged as never, "10.50.0.4");
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).toBe("missing ticket owner signature");
  });

  it(`a replayed signed ticket is capped at ${RELAY_PER_MINUTE} a minute for its owner`, async () => {
    const { sent } = chainMock();
    const owner = await newWallet();
    const tx = await partiallySignTransaction(
      [owner.keyPair],
      buildTx([await ticketIx(owner.address)]),
    );
    let ok = 0;
    let limited = 0;
    for (let i = 0; i < RELAY_PER_MINUTE + 4; i++) {
      const res = await relay(tx, `10.50.1.${i}`); // a different network each time: the owner limit still holds
      if (res.status === 200) ok++;
      else if (res.status === 429) limited++;
    }
    expect(ok).toBe(RELAY_PER_MINUTE);
    expect(limited).toBe(4);
    expect(sent).toHaveLength(RELAY_PER_MINUTE);
  });
});
