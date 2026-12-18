// The price brief card against a fake Worker: states, flag off, 404 and the vault-page filter.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setFlagOverrides } from "../../lib/analytics";
import { MarketPanel } from "./MarketPanel";

vi.mock("../../lib/auth", async (real) => ({
  ...(await real<typeof import("../../lib/auth")>()),
  accountBase: () => "https://api.test/api/v1",
}));

let reply: { status?: number; json: unknown };
const fetchMock = vi.fn();
const now = Math.floor(Date.now() / 1000);
const brief = (asset: "SOL" | "BTC", over: Record<string, unknown> = {}) => ({
  asset,
  roundId: 41,
  source: "ai",
  headline: `${asset} drifted lower over the hour`,
  bullets: ["Down 0.40% in the last hour.", "The range was narrow."],
  volatility: "calm",
  caveat: "Description of the past, not a forecast.",
  asOf: now - 120,
  updatedAt: now - 120,
  price: 142.5,
  change: { m15: -0.1, h1: -0.4, h24: 1.2, d7: null },
  ...over,
});

const mount = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(reply.json), { status: reply.status ?? 200 }));
  vi.stubGlobal("fetch", fetchMock);
  setFlagOverrides({ ai_market: true });
});
afterEach(() => {
  setFlagOverrides({});
  vi.unstubAllGlobals();
});

describe("MarketPanel", () => {
  it("renders nothing and makes no request while the flag is off", () => {
    setFlagOverrides({ ai_market: false });
    reply = { json: { briefs: [brief("SOL")], disclaimer: "x" } };
    const { container } = mount(<MarketPanel />);
    expect(container.textContent).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the AI brief with its tags, price and the fixed line", async () => {
    reply = {
      json: { briefs: [brief("SOL"), brief("BTC", { source: "template" })], disclaimer: "Description of the past, not a forecast." },
    };
    mount(<MarketPanel />);
    expect(await screen.findByText("SOL drifted lower over the hour")).toBeTruthy();
    expect(screen.getAllByText("AI")).toHaveLength(1);
    expect(screen.getAllByText("Template")).toHaveLength(1);
    expect(screen.getAllByText("calm").length).toBe(2);
    expect(screen.getAllByText("$142.50").length).toBe(2);
    expect(screen.getAllByText(/Description of the past, not a forecast\./).length).toBeGreaterThan(0);
  });

  it("says the written summary is resting for a template brief", async () => {
    reply = { json: { briefs: [brief("SOL", { source: "template" })], disclaimer: "d" } };
    mount(<MarketPanel />);
    expect(await screen.findByText("Plain-facts version. The written summary is resting.")).toBeTruthy();
  });

  it("shows an empty state before the first vault settles", async () => {
    reply = { json: { briefs: [], disclaimer: "d" } };
    mount(<MarketPanel />);
    expect(await screen.findByText("No brief yet")).toBeTruthy();
  });

  it("shows a plain error with Try again, never the raw error", async () => {
    reply = { status: 500, json: { error: { message: "boom internal" } } };
    mount(<MarketPanel />);
    // The panel retries a real failure once (about a second) before it shows the error.
    expect(await screen.findByText("Couldn't load the price brief", {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText(/boom internal/)).toBeNull();
  });

  it("renders nothing when the Worker answers 404 (its flag is off)", async () => {
    reply = { status: 404, json: { error: { message: "Route not found" } } };
    const { container } = mount(<MarketPanel />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe("");
  });

  it("on a vault page shows only that vault's brief, and nothing when there is none", async () => {
    reply = { json: { briefs: [brief("SOL", { roundId: 41 }), brief("BTC", { roundId: 41 })], disclaimer: "d" } };
    const a = mount(<MarketPanel roundId={41} />);
    expect(await a.findByText("SOL drifted lower over the hour")).toBeTruthy();
    a.unmount();
    const b = mount(<MarketPanel roundId={7} />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(b.container.textContent).toBe("");
  });
});
