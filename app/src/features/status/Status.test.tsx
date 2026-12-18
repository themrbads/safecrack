// The status page and the degraded banner against a fake status API.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { configure, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setFlagOverrides } from "../../lib/analytics";
import { DegradedBanner } from "./DegradedBanner";
import { StatusPage } from "./StatusPage";

// The first render loads the page chunk cold; a loaded machine needs more than the default 5 s.
vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 10_000 });

vi.mock("../../lib/auth", async (real) => ({
  ...(await real<typeof import("../../lib/auth")>()),
  accountBase: () => "https://api.test/api/v1",
}));

const components = (over: Record<string, string> = {}) =>
  ["database", "oracle", "rpc"].map((id) => ({
    id,
    label: id === "oracle" ? "Price feeds" : id === "rpc" ? "Solana connection" : "Database",
    status: over[id] ?? "ok",
    ...(over[id] ? { detail: "Prices are stale, so new rounds may be voided and refunded" } : {}),
  }));

const status = (over: Record<string, string> = {}, extra: Record<string, unknown> = {}) => ({
  status: Object.keys(over).length ? "degraded" : "ok",
  updatedAt: Math.floor(Date.now() / 1000) - 20,
  stale: false,
  components: components(over),
  strip: [],
  slo: {
    availabilityTarget: 0.995,
    availability30d: 0.999,
    budgetUsedPct: 20,
    roundsOnTime30d: { pct: 99.5, total: 100 },
    indexerLagP95: 40,
  },
  load: "normal",
  shed: [],
  ...extra,
});

let reply: () => { status?: number; json: unknown };
let fetched = 0;

function renderAt(el: React.ReactNode) {
  const client = new QueryClient();
  const router = createMemoryRouter([{ path: "*", element: el }], { initialEntries: ["/status"] });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  fetched = 0;
  setFlagOverrides({ status_page: true });
  vi.stubGlobal("fetch", async () => {
    fetched++;
    const { status: code = 200, json } = reply();
    return new Response(JSON.stringify(json), { status: code, headers: { "content-type": "application/json" } });
  });
});
afterEach(() => {
  setFlagOverrides({});
  vi.unstubAllGlobals();
});

describe("StatusPage", () => {
  it("says everything works and lists every part", async () => {
    reply = () => ({ json: status() });
    renderAt(<StatusPage />);
    expect(await screen.findByRole("heading", { name: "Everything is working" })).toBeTruthy();
    expect(screen.getAllByText("Working").length).toBeGreaterThan(1);
    expect(screen.getByText("99.90%")).toBeTruthy();
  });

  it("names what is affected when a part is slow", async () => {
    reply = () => ({ json: status({ oracle: "degraded" }) });
    renderAt(<StatusPage />);
    expect(await screen.findByRole("heading", { name: "Some parts are slow" })).toBeTruthy();
    expect(screen.getAllByText(/Prices are stale/).length).toBeGreaterThan(0);
  });

  it("explains paused extras when load is limited", async () => {
    reply = () => ({ json: status({}, { load: "limited", shed: ["trending"] }) });
    renderAt(<StatusPage />);
    expect(await screen.findByText(/Some extras are paused for now: trending/)).toBeTruthy();
  });

  it("shows 'not switched on' on a 404 and an error with retry on a 500", async () => {
    reply = () => ({ status: 404, json: { error: { code: "not_found", message: "Route not found" } } });
    const first = renderAt(<StatusPage />);
    expect(await screen.findByText("Status isn't switched on here yet")).toBeTruthy();
    first.unmount();
    reply = () => ({ status: 500, json: { error: { code: "internal", message: "Internal error" } } });
    renderAt(<StatusPage />);
    expect(await screen.findByText("Couldn't load the status")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("shows the placeholder and fetches nothing with the flag off", () => {
    setFlagOverrides({});
    reply = () => ({ json: status() });
    renderAt(<StatusPage />);
    expect(screen.getByText(/coming soon/)).toBeTruthy();
    expect(fetched).toBe(0);
  });
});

describe("DegradedBanner", () => {
  it("is empty when everything works", async () => {
    reply = () => ({ json: status() });
    const { container } = renderAt(<DegradedBanner />);
    await waitFor(() => expect(fetched).toBe(1));
    expect(container.textContent).toBe("");
  });

  it("shows the first affected part's plain sentence, with a link to /status", async () => {
    reply = () => ({ json: status({ oracle: "degraded" }) });
    renderAt(<DegradedBanner />);
    expect(await screen.findByText(/Safecrack is running slow/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Details" }).getAttribute("href")).toBe("/status");
  });

  it("stays quiet when the checks are stale, and when the status call fails", async () => {
    reply = () => ({ json: status({ oracle: "degraded" }, { stale: true }) });
    const a = renderAt(<DegradedBanner />);
    await waitFor(() => expect(fetched).toBe(1));
    expect(a.container.textContent).toBe("");
    a.unmount();
    reply = () => ({ status: 500, json: {} });
    const b = renderAt(<DegradedBanner />);
    await waitFor(() => expect(fetched).toBe(2));
    expect(b.container.textContent).toBe("");
  });

  it("does not fetch with the flag off", () => {
    setFlagOverrides({});
    reply = () => ({ json: status({ oracle: "degraded" }) });
    renderAt(<DegradedBanner />);
    expect(fetched).toBe(0);
  });
});
