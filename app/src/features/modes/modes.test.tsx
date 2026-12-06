// The /modes shelf: classic only with the flag off; live and upcoming cards with countdowns, and
// a sponsor line only when the API returns one (it does only with an indexed PotFunded).
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/routes";
import { setFlagOverrides } from "../../lib/analytics";
import { queryClient } from "../../state/game";
import { makeState } from "../../test/fixtures";
import { type ModeView, until } from "./api";
import { useVaultPool } from "./store";

// The tests' API is the old ops server address; pretend it's the Worker so /api/v1/modes exists.
vi.mock("../../lib/auth", async (real) => ({
  ...(await real<typeof import("../../lib/auth")>()),
  accountBase: () => "http://worker.test/api/v1",
}));

const NOW = Math.floor(Date.now() / 1000);
const POOL_B = "Beg1111111111111111111111111111111111111111";
const POOL_S = "Spo1111111111111111111111111111111111111111";

function mode(over: Partial<ModeView>): ModeView {
  return {
    id: POOL_B,
    mode: "beginner",
    title: "Beginner vault",
    blurb: "Three calls instead of five.",
    theme: { accent: "hit" },
    schedule: { type: "always" },
    phase: "live",
    opensAt: null,
    closesAt: null,
    tag: null,
    sponsor: null,
    pool: { address: POOL_B, stake: "1000000", roundSecs: 300, liveCalls: 3, pot: "12000000", nextLockAt: null },
    ...over,
  };
}

let modes: { enabled: boolean; items: ModeView[] } = { enabled: true, items: [] };
const modeFetch = vi.fn();

beforeEach(() => {
  queryClient.clear();
  useVaultPool.setState({ pool: null });
  modeFetch.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const json = String(url).includes("/modes") ? (modeFetch(url), { ...modes, now: NOW }) : { ...makeState(), now: Date.now() / 1000 };
      return new Response(JSON.stringify(json), { headers: { "content-type": "application/json" } });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  setFlagOverrides({});
});

function open(path: string) {
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  );
}

describe("/modes shelf", () => {
  it("shows only classic with vault_modes off, and never asks for modes", async () => {
    setFlagOverrides({ vault_modes: false });
    modes = { enabled: true, items: [mode({})] };
    open("/modes");
    await screen.findByRole("heading", { name: "Pick a vault" });
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Play classic" })).toBeTruthy();
    expect(modeFetch).not.toHaveBeenCalled();
  });

  it("lists live and upcoming vaults with countdowns; sponsor only when the API proves it", async () => {
    setFlagOverrides({ vault_modes: true });
    modes = {
      enabled: true,
      items: [
        mode({ closesAt: NOW + 2 * 3600 + 300 }),
        mode({
          id: POOL_S,
          mode: "sponsored",
          title: "Sponsored vault",
          phase: "upcoming",
          opensAt: NOW + 3 * 86_400 + 3600,
          sponsor: { wallet: "W", name: "Acme", url: "https://acme.example", funded: "10000000" },
          pool: { address: POOL_S, stake: "5000000", roundSecs: 900, liveCalls: 5, pot: "10000000", nextLockAt: null },
        }),
      ],
    };
    open("/modes");
    await screen.findByRole("heading", { name: "Beginner vault" });
    expect(screen.getByText(/Closes in 2h 0[45]m/)).toBeTruthy();
    expect(screen.getByText(/Opens in 3d [01]h/)).toBeTruthy();
    expect(screen.getByText("3 calls")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Acme" }).getAttribute("rel")).toContain("noopener");
    expect(screen.getAllByText(/Pot funded by/)).toHaveLength(1);
    // Only a live vault offers tickets.
    expect(screen.getAllByRole("link", { name: "Play this vault" })).toHaveLength(1);
  });

  it("says when the next vault locks, or that the first ticket opens one", async () => {
    setFlagOverrides({ vault_modes: true });
    const soon = NOW + 600;
    modes = {
      enabled: true,
      items: [
        mode({ pool: { ...mode({}).pool, nextLockAt: soon } }),
        mode({ id: POOL_S, pool: { ...mode({}).pool, address: POOL_S, nextLockAt: null } }),
      ],
    };
    open("/modes");
    await screen.findByText(/Next vault locks at/);
    expect(screen.getAllByText(/No vault open yet/)).toHaveLength(1);
  });

  it("server with modes off shows classic only", async () => {
    setFlagOverrides({ vault_modes: true });
    modes = { enabled: false, items: [] };
    open("/modes");
    await screen.findByRole("heading", { name: "Pick a vault" });
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });
});

describe("until", () => {
  it("reads days, hours and minutes", () => {
    expect(until(3 * 86_400 + 2 * 3600)).toBe("3d 2h");
    expect(until(3600 + 5 * 60)).toBe("1h 05m");
    expect(until(125)).toBe("2:05");
    expect(until(-4)).toBe("0:00");
  });
});
