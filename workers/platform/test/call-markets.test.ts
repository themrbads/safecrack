// Call markets (ADR 0038): the sponsored relay co-signs only a player's pm-AMM buy or claim.
import { getSetComputeUnitLimitInstruction } from "@solana-program/compute-budget";
import { AccountRole, address, type Instruction, partiallySignTransaction } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { ATA_PROGRAM, PM_AMM_PROGRAM } from "../src/lib/game/call-markets";
import { newWallet, randomAddress } from "./helpers";
import { buildTx, callWith, chainMock, hot, useHotKey, wire } from "./security/helpers";

const PLAY_USDC = address("4m6RasYPotduEiQqBZAgcrVuSNtCFmPCXfkHSXZv2grg");
const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const SYSTEM = address("11111111111111111111111111111111");
const ON = { FEATURE_CALL_MARKETS: "on" };
const market = address(randomAddress());
const yes = address(randomAddress());
const no = address(randomAddress());

function swapIx(owner: string, collateral: string = PLAY_USDC): Instruction {
  const w = (a: string) => ({ address: address(a), role: AccountRole.WRITABLE });
  const data = new Uint8Array(25);
  data.set([248, 198, 158, 145, 225, 117, 135, 200]);
  data[9] = 64; // amount_in, min_output: any value
  return {
    programAddress: address(PM_AMM_PROGRAM),
    accounts: [
      { address: address(owner), role: AccountRole.WRITABLE_SIGNER },
      w(market),
      { address: address(collateral), role: AccountRole.READONLY },
      w(yes),
      w(no),
      ...Array.from({ length: 6 }, () => w(randomAddress())),
      { address: TOKEN, role: AccountRole.READONLY },
    ],
    data,
  };
}

function ataIx(payer: string, owner: string, mint: string): Instruction {
  return {
    programAddress: address(ATA_PROGRAM),
    accounts: [
      { address: address(payer), role: AccountRole.WRITABLE_SIGNER },
      { address: address(randomAddress()), role: AccountRole.WRITABLE },
      { address: address(owner), role: AccountRole.READONLY },
      { address: address(mint), role: AccountRole.READONLY },
      { address: SYSTEM, role: AccountRole.READONLY },
      { address: TOKEN, role: AccountRole.READONLY },
    ],
    data: new Uint8Array([1]),
  };
}

describe("call market relay", () => {
  useHotKey();

  async function relay(
    ixs: Instruction[],
    owner: Awaited<ReturnType<typeof newWallet>>,
    ip: string,
    flags = ON,
  ) {
    const tx = await partiallySignTransaction([owner.keyPair], buildTx(ixs));
    return callWith("/api/v1/game/calls/relay", flags, { body: { tx: wire(tx) }, ip });
  }

  it("answers 404 while the flag is off", async () => {
    expect(
      (await callWith("/api/v1/game/calls/config", { FEATURE_CALL_MARKETS: "off" })).status,
    ).toBe(404);
    const owner = await newWallet();
    expect(
      (await relay([swapIx(owner.address)], owner, "10.70.0.1", { FEATURE_CALL_MARKETS: "off" }))
        .status,
    ).toBe(404);
  });

  it("names the relayer as the fee payer", async () => {
    const res = await callWith("/api/v1/game/calls/config", ON);
    expect(await res.json()).toEqual({ relayer: hot.address });
  });

  it("co-signs a buy with the player's token accounts paid by the relayer", async () => {
    const { sent } = chainMock();
    const owner = await newWallet();
    const ixs = [
      getSetComputeUnitLimitInstruction({ units: 1_400_000 }),
      ataIx(hot.address, owner.address, PLAY_USDC),
      ataIx(hot.address, owner.address, yes),
      ataIx(hot.address, owner.address, no),
      swapIx(owner.address),
    ];
    const res = await relay(ixs, owner, "10.70.0.2");
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it("refuses a transfer from the relayer, an account for someone else, a foreign mint or another collateral", async () => {
    const { sent } = chainMock();
    const owner = await newWallet();
    const drain: Instruction = {
      programAddress: SYSTEM,
      accounts: [
        { address: hot.address, role: AccountRole.WRITABLE_SIGNER },
        { address: owner.address, role: AccountRole.WRITABLE },
      ],
      data: new Uint8Array([2, 0, 0, 0, 0, 202, 154, 59, 0, 0, 0, 0]),
    };
    const cases: [Instruction[], string][] = [
      [[drain, swapIx(owner.address)], "only call market trades are relayed"],
      [
        [ataIx(hot.address, randomAddress(), yes), swapIx(owner.address)],
        "token accounts must belong to the player",
      ],
      [
        [ataIx(hot.address, owner.address, randomAddress()), swapIx(owner.address)],
        "token account for another mint",
      ],
      [[swapIx(owner.address, address(randomAddress()))], "unknown collateral"],
      [[swapIx(owner.address), swapIx(owner.address)], "exactly one trade per transaction"],
      [
        [getSetComputeUnitLimitInstruction({ units: 2_000_000 }), swapIx(owner.address)],
        "compute limit too high",
      ],
    ];
    let n = 10;
    for (const [ixs, message] of cases) {
      const res = await relay(ixs, owner, `10.70.0.${n++}`);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { message: string } }).error.message).toBe(message);
    }
    expect(sent).toHaveLength(0);
  });

  it("refuses a trade the player didn't sign", async () => {
    const { sent } = chainMock();
    const owner = await newWallet();
    const tx = buildTx([swapIx(owner.address)]);
    const res = await callWith("/api/v1/game/calls/relay", ON, {
      body: { tx: wire(tx) },
      ip: "10.70.0.30",
    });
    expect(res.status).toBe(400);
    expect(sent).toHaveLength(0);
  });
});
