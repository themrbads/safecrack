// Live call prices against a fake chain reader: flag off, loading, empty, error, content, claims.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import deployment from "../../../../deployments/devnet.json";
import { setFlagOverrides } from "../../lib/analytics";
import type { GameState, Round } from "../../lib/types";
import { CallPrices, friendly, splitViews, vaultsToRead } from "./CallPrices";
import type { CallMarketView } from "./client";
import type { CallMarket } from "./pmamm";

const load = vi.fn<(...a: unknown[]) => Promise<CallMarketView[]>>();
vi.mock("./client", () => ({ loadCallMarkets: (...a: unknown[]) => load(...a), buy: vi.fn(), claim: vi.fn() }));

const now = 1_796_720_000;
const round = (id: number, over: Partial<Round> = {}): Round => ({
  id,
  lock: now + 100,
  end: now + 1000,
  state: 0,
  tickets: 0,
  stakes: 0,
  pickCounts: Array(32).fill(0),
  start: [null, null],
  endPrices: [null, null],
  result: null,
  pot: 0,
  winners: 0,
  share: 0,
  paidScore: 255,
  ...over,
});
const s = {
  now,
  programId: "x",
  pool: {
    address: deployment.cryptoPool.address,
    stake: 5_000_000,
    posterCutBps: 500,
    roundSecs: 900,
    carry: 0,
    roundsWithoutWin: 0,
    valveRounds: 8,
    priceWindowSecs: 180,
    roundsPlayed: 1,
    legs: ["SOL ends higher", "BTC ends higher", "SOL beats BTC", "SOL moves", "BTC moves"].map((label) => ({
      kind: 0,
      a: 0,
      b: 0,
      bps: 0,
      label,
    })),
  },
  prices: { SOL: null, BTC: null },
  taking: [round(440), round(441)],
  running: round(439),
  recent: [round(438, { state: 1, result: 1 })],
  tickets: [],
  me: { usdc: 50_000_000, hasTokenAccount: true },
} as GameState;

const market = (over: Partial<CallMarket> = {}): CallMarket => ({
  authority: "3RdTgX79BrGQ9K2sz2uhpGv5w7ExUMnLNc1DMyUj1fq6",
  collateralMint: "4m6RasYPotduEiQqBZAgcrVuSNtCFmPCXfkHSXZv2grg",
  yesMint: "7cJK3pdn3CWRi5xQLLvkxXMMhEiPoRiQ8bJ4i3vAvbtd",
  noMint: "76u18bornSrVpzDMoVdAyh8cs46SAj7GyyoBWQtmFMNS",
  startTs: now - 600,
  endTs: now + 1000,
  lZero: 394_106,
  reserveYes: 7_437_359,
  reserveNo: 8_270_992,
  lastAccrualTs: now - 60,
  resolved: false,
  winningSide: 0,
  ...over,
});
const view = (roundId: number, leg: number, over: Partial<CallMarketView> = {}, m: Partial<CallMarket> = {}): CallMarketView => ({
  roundId,
  leg,
  address: `addr-${roundId}-${leg}`,
  m: market(m),
  yes: 0,
  no: 0,
  ...over,
});

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <CallPrices s={s} now={now} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => {
  load.mockReset();
  setFlagOverrides({ call_markets: true });
});
afterEach(() => setFlagOverrides({}));

describe("CallPrices", () => {
  it("shows nothing with the flag off", () => {
    setFlagOverrides({});
    const { container } = mount();
    expect(container.textContent).toBe("");
    expect(load).not.toHaveBeenCalled();
  });

  it("loads, then shows the five calls of the featured vault with their price", async () => {
    load.mockResolvedValue([0, 1, 2, 3, 4].map((leg) => view(440, leg)));
    mount();
    expect(screen.getByRole("status", { name: /Loading call prices/ })).toBeTruthy();
    expect(await screen.findByText("1. SOL ends higher")).toBeTruthy();
    expect(screen.getAllByText(/^\d+% (YES|NO)$/)).toHaveLength(5);
    expect(screen.getAllByRole("button", { name: "Buy YES" })).toHaveLength(5);
    expect(screen.getByText(/Vault 440/)).toBeTruthy();
  });

  it("says so when no vault has prices open", async () => {
    load.mockResolvedValue([]);
    mount();
    expect(await screen.findByText("No call prices open right now")).toBeTruthy();
  });

  it("offers a retry when the chain can't be read", async () => {
    load.mockRejectedValue(new Error("429"));
    mount();
    expect(await screen.findByText("Couldn't load the call prices")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("lists a settled call you won with a claim button", async () => {
    load.mockResolvedValue([view(438, 0, { yes: 3_000_000 }, { resolved: true, winningSide: 1, endTs: now - 100 })]);
    mount();
    expect(await screen.findByText(/You can claim 3.00 play-USDC/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Claim" })).toBeTruthy();
  });
});

describe("splitViews and helpers", () => {
  it("features the soonest-ending open vault and finds claims and waiting positions", () => {
    const views = [
      view(441, 0, {}, { endTs: now + 1900 }),
      view(440, 1),
      view(440, 0),
      view(438, 2, { no: 2 }, { resolved: true, winningSide: 2, endTs: now - 10 }),
      view(438, 3, { yes: 2 }, { resolved: true, winningSide: 2, endTs: now - 10 }),
      view(439, 4, { yes: 1 }, { endTs: now - 5 }),
    ];
    const { featured, claimable, waiting } = splitViews(views, now);
    expect(featured.map((v) => [v.roundId, v.leg])).toEqual([
      [440, 0],
      [440, 1],
    ]);
    expect(claimable.map((v) => v.leg)).toEqual([2]);
    expect(waiting.map((v) => v.leg)).toEqual([4]);
  });
  it("reads the vaults taking tickets, the running one and the last settled ones", () => {
    expect(vaultsToRead(s)).toEqual([440, 441, 439, 438]);
  });
  it("never shows raw errors", () => {
    expect(friendly(new Error("custom program error: 0x1777 6007"))).toMatch(/price moved/);
    expect(friendly(new Error("User rejected the request"))).toMatch(/cancelled/);
    expect(friendly(new Error("boom"))).toBe("Couldn't send your trade. You weren't charged. Try again.");
  });
});
