// Your limits screen (confirmation step, pending text, failure paths), the lock screen and the reminder clock.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, configure, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGAL_VERSION, type PlayLimitsState } from "../../../../packages/shared/src/security";
import { parseRefusal, useRefusal } from "../../lib/play-refusal";
import { PlayLimitsPage } from "./PlayLimitsPage";
import { PlayLockHost } from "./PlayLockHost";
import { useSessionClock } from "./ReminderHost";
import { activeLock, nextUtcMidnight } from "./rules";

// The machine is shared and slow: give async queries more time before a test calls it failed.
configure({ asyncUtilTimeout: 8000 });
vi.setConfig({ testTimeout: 30_000 });

vi.mock("../../lib/auth", async (real) => ({
  ...(await real<typeof import("../../lib/auth")>()),
  accountBase: () => "https://api.test/api/v1",
}));

const NOW = 1_796_000_000; // a fixed server clock
const state = (over: Partial<PlayLimitsState> = {}): PlayLimitsState => ({
  enabled: true,
  limits: { dailyTickets: 10, reminderMinutes: null },
  pending: null,
  ticketsToday: 3,
  coolOffUntil: null,
  now: NOW,
  ...over,
});

type Reply = { status?: number; json: unknown };
let replies: Record<string, Reply | ((body: unknown) => Reply)>;
const calls: { method: string; path: string; body: unknown }[] = [];
const config = (playLimits: boolean): Reply => ({ json: { ageGate: false, playLimits, legalVersion: LEGAL_VERSION } });

beforeEach(() => {
  calls.length = 0;
  replies = {};
  useRefusal.getState().set(null);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const path = new URL(String(input)).pathname.replace("/api/v1", "");
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method: init.method ?? "GET", path, body });
      const r = replies[path] ?? { status: 404, json: { error: { code: "not_found", message: "no" } } };
      const out = typeof r === "function" ? r(body) : r;
      return new Response(JSON.stringify(out.json), { status: out.status ?? 200 });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function mount(ui: React.ReactNode, path = "/") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: "*", element: ui }], { initialEntries: [path] });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("rules", () => {
  it("finds the next UTC midnight", () => {
    expect(nextUtcMidnight(86_400 * 3 + 5)).toBe(86_400 * 4);
    expect(nextUtcMidnight(86_400 * 3)).toBe(86_400 * 4);
  });
  it("a cool-off wins over a daily limit, which wins over an old refusal", () => {
    const cool = state({ coolOffUntil: NOW + 100, ticketsToday: 99 });
    expect(activeLock(cool, null, NOW)?.reason).toBe("cool_off");
    expect(activeLock(state({ ticketsToday: 10 }), null, NOW)).toEqual({ reason: "daily_limit", until: nextUtcMidnight(NOW) });
    expect(activeLock(state(), { reason: "cool_off", until: NOW + 5 }, NOW)?.reason).toBe("cool_off");
    expect(activeLock(state(), { reason: "cool_off", until: NOW - 5 }, NOW)).toBeNull();
    expect(activeLock(state({ limits: { dailyTickets: null, reminderMinutes: null }, ticketsToday: 500 }), null, NOW)).toBeNull();
    expect(activeLock(state({ coolOffUntil: NOW - 1 }), null, NOW)).toBeNull();
    expect(activeLock(null, null, NOW)).toBeNull();
  });
  it("reads a refusal out of a 403 body and ignores other errors", () => {
    expect(parseRefusal({ error: { code: "forbidden", message: "x", details: { reason: "cool_off", until: 5 } } })).toEqual({
      reason: "cool_off",
      until: 5,
    });
    expect(parseRefusal({ error: { code: "forbidden", message: "x", details: { reason: "guidelines" } } })).toBeNull();
    expect(parseRefusal({})).toBeNull();
    expect(parseRefusal(null)).toBeNull();
  });
});

describe("Responsible play screen", () => {
  it("says 'Not available' and loads no limits when the feature is off", async () => {
    replies["/security/config"] = config(false);
    mount(<PlayLimitsPage />);
    expect(await screen.findByText("Not available")).toBeTruthy();
    expect(calls.some((c) => c.path.startsWith("/play-limits"))).toBe(false);
  });

  it("asks a signed-out player to sign in", async () => {
    replies["/security/config"] = config(true);
    replies["/play-limits/me"] = { status: 401, json: { error: { code: "unauthorized", message: "Sign in first" } } };
    mount(<PlayLimitsPage />);
    expect(await screen.findByText("Sign in to set limits")).toBeTruthy();
  });

  it("shows an error state with a retry and no raw error text", async () => {
    replies["/security/config"] = config(true);
    replies["/play-limits/me"] = { status: 500, json: { error: { code: "internal", message: "stack trace here" } } };
    mount(<PlayLimitsPage />);
    expect(await screen.findByText("Couldn't load your limits")).toBeTruthy();
    expect(screen.queryByText(/stack trace/)).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("shows the current limits and saves a changed one", async () => {
    replies["/security/config"] = config(true);
    replies["/play-limits/me"] = (body) =>
      body ? { json: state({ limits: { dailyTickets: 5, reminderMinutes: 60 } }) } : { json: state() };
    mount(<PlayLimitsPage />);
    const daily = (await screen.findByLabelText("Daily ticket limit")) as HTMLSelectElement;
    expect(daily.value).toBe("10");
    const save = screen.getByRole("button", { name: "Save limits" });
    expect(save).toHaveProperty("disabled", true);
    fireEvent.change(daily, { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Session reminder"), { target: { value: "60" } });
    fireEvent.click(save);
    await waitFor(() => expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ dailyTickets: 5, reminderMinutes: 60 }));
  });

  it("shows when a higher limit starts", async () => {
    replies["/security/config"] = config(true);
    replies["/play-limits/me"] = {
      json: state({ pending: { limits: { dailyTickets: 50, reminderMinutes: null }, effectiveAt: NOW + 86_400 } }),
    };
    mount(<PlayLimitsPage />);
    expect(await screen.findByText(/Your higher limit takes effect on/)).toBeTruthy();
  });

  it("explains the cool-off before starting it, can be cancelled, and posts only after the confirm", async () => {
    replies["/security/config"] = config(true);
    replies["/play-limits/me"] = { json: state() };
    replies["/play-limits/cool-off"] = { json: state({ coolOffUntil: NOW + 7 * 86_400 }) };
    mount(<PlayLimitsPage />);
    fireEvent.change(await screen.findByLabelText("How long"), { target: { value: "168" } });
    fireEvent.click(screen.getByRole("button", { name: "Start a cool-off" }));
    expect(await screen.findByText("It can't be ended early. Not by you, and not by us.")).toBeTruthy();
    expect(screen.getByTestId("ends-on").textContent).toBeTruthy();
    expect(within(screen.getByRole("dialog")).getByText(/7 days/)).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Start a cool-off" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start cool-off" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ hours: 168 }));
    expect(await screen.findByText(/Your cool-off ends on/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start a cool-off" })).toBeNull();
  });

  it("keeps the confirm open and says so when the cool-off can't be saved", async () => {
    replies["/security/config"] = config(true);
    replies["/play-limits/me"] = { json: state() };
    replies["/play-limits/cool-off"] = { status: 500, json: { error: { code: "internal", message: "boom" } } };
    mount(<PlayLimitsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Start a cool-off" }));
    fireEvent.click(await screen.findByRole("button", { name: "Start cool-off" }));
    expect(await screen.findByText(/Nothing changed/)).toBeTruthy();
    expect(screen.queryByText("boom")).toBeNull();
  });
});

describe("PlayLockHost", () => {
  const app = <PlayLockHost>the vault</PlayLockHost>;
  it("shows the lock instead of the vault during a cool-off, but not on other screens", async () => {
    replies["/security/config"] = config(true);
    replies["/play-limits/me"] = { json: state({ coolOffUntil: Math.floor(Date.now() / 1000) + 3600 }) };
    const { unmount } = mount(app, "/");
    expect(await screen.findByText("You're taking a break")).toBeTruthy();
    expect(screen.queryByText("the vault")).toBeNull();
    expect(screen.getByTestId("lock-until")).toBeTruthy();
    unmount();
    mount(app, "/you");
    expect(await screen.findByText("the vault")).toBeTruthy();
  });
  it("shows the daily-limit lock after the server refuses a ticket, and explains the reset", async () => {
    replies["/security/config"] = config(true);
    replies["/play-limits/me"] = { json: state() };
    mount(app, "/");
    await screen.findByText("the vault");
    act(() => useRefusal.getState().set({ reason: "daily_limit", until: Math.floor(Date.now() / 1000) + 3600 }));
    expect(await screen.findByText("You've reached your daily ticket limit")).toBeTruthy();
    expect(screen.getByText(/resets at midnight UTC/)).toBeTruthy();
  });
  it("changes nothing when the feature is off", async () => {
    replies["/security/config"] = config(false);
    mount(app, "/");
    act(() => useRefusal.getState().set({ reason: "cool_off", until: Math.floor(Date.now() / 1000) + 3600 }));
    expect(await screen.findByText("the vault")).toBeTruthy();
  });
});

describe("session clock", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it("is due after the chosen minutes of visible time, then starts over", () => {
    const { result } = renderHook(() => useSessionClock(30, 60_000));
    act(() => void vi.advanceTimersByTime(29 * 60_000));
    expect(result.current.due).toBe(false);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(result.current.due).toBe(true);
    act(() => result.current.clear());
    expect(result.current.due).toBe(false);
    act(() => void vi.advanceTimersByTime(30 * 60_000));
    expect(result.current.due).toBe(true);
  });
  it("never fires with no reminder set, and doesn't count a hidden tab", () => {
    const off = renderHook(() => useSessionClock(null, 60_000));
    act(() => void vi.advanceTimersByTime(3 * 3_600_000));
    expect(off.result.current.due).toBe(false);
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const on = renderHook(() => useSessionClock(30, 60_000));
    act(() => void vi.advanceTimersByTime(2 * 3_600_000));
    expect(on.result.current.due).toBe(false);
    hidden.mockRestore();
  });
});
