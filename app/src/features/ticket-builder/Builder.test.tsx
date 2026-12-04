// The ticket builder inside the real app shell: set five calls, lock, and the undo window
// (Undo, Escape, and the shorter window near the lock). The server and the chain are faked.
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/routes";
import { buyTicket } from "../../lib/chain";
import { EMPTY } from "../../lib/game";
import { queryClient, useExpected } from "../../state/game";
import { useUi } from "../../state/ui";
import { makeState } from "../../test/fixtures";

vi.mock("../../lib/chain", async (real) => ({
  ...(await real<typeof import("../../lib/chain")>()),
  buyTicket: vi.fn(async () => "sig-test"),
  faucet: vi.fn(async () => ({})),
}));

let state = makeState();

beforeEach(() => {
  vi.mocked(buyTicket).mockClear();
  queryClient.clear();
  useExpected.setState({ list: [] });
  useUi.setState({ draft: EMPTY, queued: null, step: null, lastBuy: null, toast: null, funding: null, busy: false });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () => new Response(JSON.stringify({ ...state, now: Date.now() / 1000 }), { headers: { "content-type": "application/json" } }),
    ),
  );
});
afterEach(() => {
  const q = useUi.getState().queued;
  if (q) clearTimeout(q.id);
  vi.unstubAllGlobals();
});

async function openApp() {
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ["/"] })} />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "Set five calls" });
}

/** Set all five calls: yes, no, yes, no, yes. */
function setCalls() {
  const groups = screen.getAllByRole("group").filter((g) => g.getAttribute("aria-labelledby")?.startsWith("leg-"));
  groups.forEach((g, i) =>
    fireEvent.click(screen.getAllByText(i % 2 ? "No" : "Yes", { selector: "button" }).filter((b) => g.contains(b))[0]!),
  );
}

describe("ticket builder", () => {
  it("locks only once all five calls are set, then waits with Undo", async () => {
    state = makeState();
    await openApp();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Set 5 more calls" }).disabled).toBe(true);
    setCalls();
    fireEvent.click(screen.getByRole("button", { name: /Lock ticket/ }));
    const undo = await screen.findByRole("button", { name: /Undo. Your ticket sends in 3 seconds/ });
    fireEvent.click(undo);
    expect(useUi.getState().queued).toBeNull();
    await screen.findByText(/Cancelled. Nothing was paid/);
    expect(useUi.getState().draft).toEqual([true, false, true, false, true]); // calls kept
    expect(buyTicket).not.toHaveBeenCalled();
  });

  it("cancels with Escape", async () => {
    state = makeState();
    await openApp();
    setCalls();
    fireEvent.click(screen.getByRole("button", { name: /Lock ticket/ }));
    await screen.findByRole("button", { name: /Undo/ });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useUi.getState().queued).toBeNull();
    expect(buyTicket).not.toHaveBeenCalled();
  });

  it("shortens the undo window near the lock", async () => {
    state = makeState({ lockIn: 10.6 });
    await openApp();
    setCalls();
    fireEvent.click(screen.getByRole("button", { name: /Lock ticket/ }));
    await screen.findByRole("button", { name: /sends in 2 seconds/ });
  });

  it("sends at once when there is no time left for an undo", async () => {
    state = makeState({ lockIn: 6, next: false });
    await openApp();
    setCalls();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Lock ticket/ })));
    await waitFor(() => expect(buyTicket).toHaveBeenCalledTimes(1));
    expect(vi.mocked(buyTicket).mock.calls[0]![1]).toMatchObject({ roundId: 42, picks: 0b10101 });
    await waitFor(() => expect(useUi.getState().lastBuy?.sig).toBe("sig-test"));
  });

  it("refuses to buy from a server that names another program", async () => {
    state = { ...makeState({ lockIn: 6, next: false }), programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" };
    await openApp();
    setCalls();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Lock ticket/ })));
    await screen.findByText(/runs a different Safecrack program/);
    expect(buyTicket).not.toHaveBeenCalled();
  });

  it("takes Y, N and Backspace from the keyboard", async () => {
    state = makeState();
    await openApp();
    for (const key of ["y", "n", "y"]) fireEvent.keyDown(window, { key });
    expect(useUi.getState().draft).toEqual([true, false, true, null, null]);
    fireEvent.keyDown(window, { key: "Backspace" });
    expect(useUi.getState().draft).toEqual([true, false, null, null, null]);
  });
});

describe("beginner vault (two calls off)", () => {
  const beginner = () => {
    const s = makeState();
    s.pool.legs = s.pool.legs.map((l, i) => (i >= 3 ? { ...l, kind: 4, label: "" } : l));
    return s;
  };

  it("shows three calls, dims the off ones and never lets them be picked", async () => {
    state = beginner();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: ["/"] })} />
      </QueryClientProvider>,
    );
    await screen.findByRole("heading", { name: "Set three calls" });
    const off = screen.getAllByLabelText(/is off in this vault/);
    expect(off).toHaveLength(2);
    for (const li of off) expect(li.querySelector("button")).toBeNull();
    // Y on every call: the keyboard skips the off calls, which stay "no".
    for (let i = 0; i < 5; i++) fireEvent.keyDown(window, { key: "y" });
    expect(useUi.getState().draft.slice(0, 3)).toEqual([true, true, true]);
    expect(
      useUi
        .getState()
        .draft.slice(3)
        .every((p) => p !== true),
    ).toBe(true);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Lock ticket/ })));
    await screen.findByRole("button", { name: /Undo/ });
    fireEvent.keyDown(window, { key: "Escape" });
  });

  it("locks a beginner ticket with the off calls as no", async () => {
    state = { ...beginner(), taking: makeState({ lockIn: 6, next: false }).taking };
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: ["/"] })} />
      </QueryClientProvider>,
    );
    await screen.findByRole("heading", { name: "Set three calls" });
    for (const key of ["y", "y", "y"]) fireEvent.keyDown(window, { key });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Lock ticket/ })));
    await waitFor(() => expect(buyTicket).toHaveBeenCalledTimes(1));
    expect(vi.mocked(buyTicket).mock.calls[0]![1]).toMatchObject({ picks: 0b00111 });
  });
});
