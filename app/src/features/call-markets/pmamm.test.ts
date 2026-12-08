// @vitest-environment node
import { Buffer } from "buffer";
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
// The keeper's copy of the id rule: both sides must name the same market.
import { callMarketId as keeperId } from "../../../../ops/pmamm-lib.mjs";
import market from "./fixtures/market-440-1";
import sdk from "./fixtures/sdk-ix-440-1";
import {
  CALL_KEEPER,
  buyInstructions,
  callMarketId,
  claimIx,
  decodeMarket,
  marketAddress,
  marketState,
  minOut,
  priceLabel,
  quoteBuy,
  swapIx,
} from "./pmamm";

const data = Uint8Array.from(Buffer.from(market.base64, "base64"));
const owner = new PublicKey("45MMsDDz6qFP6BBhF14cFuPvJ5hyy77gUa72TzufGSiH");
const addr = new PublicKey(market.address);
const keys = (ix: { keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[] }) =>
  ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]);

describe("call market ids", () => {
  it("match the keeper's rule and the live market of vault 440, call 1", () => {
    expect(callMarketId(2, 440, 0)).toBe(keeperId(2, 440, 0));
    expect(callMarketId(2, 9_999, 4)).toBe(keeperId(2, 9_999, 4));
    expect(marketAddress(callMarketId(2, 440, 0)).toBase58()).toBe(market.address);
  });
  it("give every call of every vault its own market", () => {
    const ids = new Set<bigint>();
    for (let r = 438; r < 446; r++) for (let leg = 0; leg < 5; leg++) ids.add(callMarketId(2, r, leg));
    expect(ids.size).toBe(40);
  });
});

describe("decodeMarket", () => {
  it("reads the account the way the pm-AMM SDK does", () => {
    const m = decodeMarket(data);
    expect(m).not.toBeNull();
    const e = market.expected;
    expect(m).toMatchObject({
      authority: e.authority,
      collateralMint: e.collateralMint,
      yesMint: e.yesMint,
      noMint: e.noMint,
      startTs: e.startTs,
      endTs: e.endTs,
      lastAccrualTs: e.lastAccrualTs,
      resolved: e.resolved,
      winningSide: e.winningSide,
    });
    expect(m?.lZero).toBeCloseTo(e.lZero, 6);
    expect(m?.reserveYes).toBeCloseTo(e.reserveYes, 4);
    expect(m?.reserveNo).toBeCloseTo(e.reserveNo, 4);
    expect(m?.authority).toBe(CALL_KEEPER.toBase58());
  });
  it("refuses an account that is not a market", () => {
    expect(decodeMarket(new Uint8Array(443))).toBeNull();
    expect(decodeMarket(data.subarray(0, 100))).toBeNull();
  });
});

describe("price and quotes", () => {
  const m = decodeMarket(data)!;
  const at = m.lastAccrualTs;
  it("prices YES from the reserves, about 52% after the first trades", () => {
    const s = marketState(m, at);
    expect(s.price).toBeGreaterThan(0.5);
    expect(s.price).toBeLessThan(0.55);
    expect(priceLabel(s)).toBe("52% YES");
    expect(priceLabel({ price: 0.3, winner: null })).toBe("70% NO");
    expect(priceLabel({ price: 1, winner: "yes" })).toBe("Came YES");
  });
  it("quotes a buy that pays more than the stake when the side is under 100%", () => {
    const s = marketState(m, at);
    const yes = quoteBuy(s, "yes", 2_000_000);
    const no = quoteBuy(s, "no", 2_000_000);
    expect(yes).toBeGreaterThan(2_000_000);
    expect(no).toBeGreaterThan(yes); // NO is the cheaper side here
    expect(minOut(1_000_000)).toBe(990_000);
  });
  it("quotes nothing once the market has ended or is resolved", () => {
    expect(quoteBuy(marketState(m, m.endTs + 1), "yes", 1_000_000)).toBe(0);
    expect(quoteBuy(marketState({ ...m, winningSide: 1 }, at), "yes", 1_000_000)).toBe(0);
    expect(marketState(m, m.endTs + 10).expired).toBe(true);
  });
});

describe("instructions", () => {
  const m = decodeMarket(data)!;
  it("builds the same swap as the pm-AMM SDK", () => {
    const ix = swapIx({ owner, market: addr, m, side: "no", amountIn: 2_000_000, minOutput: 1_000_000 });
    expect(keys(ix)).toEqual(sdk.swap.keys);
    expect(Buffer.from(ix.data).toString("hex")).toBe(sdk.swap.data);
  });
  it("builds the same claim as the pm-AMM SDK", () => {
    const ix = claimIx({ owner, market: addr, m });
    expect(keys(ix)).toEqual(sdk.claim.keys);
    expect(Buffer.from(ix.data).toString("hex")).toBe(sdk.claim.data);
  });
  it("lets a fee payer other than the buyer pay for the token accounts", () => {
    const payer = new PublicKey("Gce2z3Hu37x5z8GEe2DJtKx4SdJPA9csAgE69tCokCGv");
    const ixs = buyInstructions({ owner, payer, market: addr, m, side: "yes", amountIn: 1_000_000, minOutput: 1 });
    expect(ixs).toHaveLength(5);
    for (const ix of ixs.slice(1, 4)) {
      expect(ix.keys[0]?.pubkey.equals(payer)).toBe(true);
      expect(ix.keys[2]?.pubkey.equals(owner)).toBe(true);
    }
    expect(ixs[4]?.keys.some((k) => k.pubkey.equals(payer))).toBe(false);
  });
});
