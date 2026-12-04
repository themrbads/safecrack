// The bell, the inbox and the settings screen against a fake account server.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setFlagOverrides } from "../../lib/analytics";
import { InboxPage } from "./InboxPage";
import { NotificationBell } from "./NotificationBell";
import { PrefsPage } from "./PrefsPage";

vi.mock("../../lib/auth", async (real) => ({
  ...(await real<typeof import("../../lib/auth")>()),
  accountBase: () => "https://api.test/api/v1",
}));

type Handler = (url: URL, init: RequestInit) => { status?: number; json: unknown };
let handler: Handler;
const calls: { method: string; path: string; body: unknown }[] = [];

const item = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  kind: "result_ready",
  title: `Result ${id}`,
  body: "3 of 5 calls right",
  url: "/vault/12",
  count: 1,
  actor: null,
  createdAt: Date.now() / 1000 - 60,
  updatedAt: Date.now() / 1000 - 60,
  read: false,
  ...over,
});

const KINDS = [
  { kind: "result_ready", section: "game", defaults: { inapp: true, push: true, email: false }, inappOptional: false, urgent: true },
  {
    kind: "community_post",
    section: "community",
    defaults: { inapp: true, push: false, email: false },
    inappOptional: true,
    urgent: false,
  },
];
const SETTINGS = { quietStart: null, quietEnd: null, tzOffset: 0, digest: false, pausedUntil: null, showPreviews: false, newVault: "off" };

function mount(ui: React.ReactNode, path = "/") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: "*", element: ui }], { initialEntries: [path] });
  const out = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, ...out };
}

beforeEach(() => {
  calls.length = 0;
  setFlagOverrides({ notifications: true, web_push: false });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = new URL(String(input));
      calls.push({
        method: init.method ?? "GET",
        path: url.pathname.replace("/api/v1", ""),
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      const r = handler(url, init);
      return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
    }),
  );
});
afterEach(() => {
  setFlagOverrides({});
  vi.unstubAllGlobals();
});

describe("NotificationBell", () => {
  it("is not there while the flag is off, and makes no request", () => {
    setFlagOverrides({ notifications: false });
    handler = () => ({ json: { count: 4 } });
    mount(<NotificationBell />);
    expect(screen.queryByRole("button", { name: /notifications/i })).toBeNull();
    expect(calls).toHaveLength(0);
  });
  it("shows the unread count, and 99+ for 100", async () => {
    handler = () => ({ json: { count: 100 } });
    mount(<NotificationBell />);
    expect(await screen.findByRole("button", { name: "Notifications, 99+ unread" })).toBeTruthy();
    expect(screen.getByText("99+")).toBeTruthy();
  });
  it("shows no badge at zero and stays quiet when signed out", async () => {
    handler = () => ({ status: 401, json: { error: { code: "unauthorized", message: "Sign in" } } });
    mount(<NotificationBell />);
    const bell = await screen.findByRole("button", { name: "Notifications" });
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(bell.querySelector(".bell-badge")).toBeNull();
  });
  it("opens the inbox", async () => {
    handler = () => ({ json: { count: 1 } });
    const { router } = mount(<NotificationBell />);
    fireEvent.click(await screen.findByRole("button", { name: /Notifications/ }));
    expect(router.state.location.pathname).toBe("/notifications");
  });
});

describe("InboxPage", () => {
  it("lists items, marks one read and opens it", async () => {
    handler = (url) => {
      if (url.pathname.endsWith("/notifications/read")) return { json: { ok: true, count: 0 } };
      return { json: { items: [item(1), item(2, { read: true, title: "Old one" })], nextCursor: null } };
    };
    const { router } = mount(<InboxPage />);
    fireEvent.click(await screen.findByRole("button", { name: /Result 1/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/vault/12"));
    expect(calls.find((c) => c.path === "/notifications/read")?.body).toEqual({ ids: [1] });
  });
  it("shows a grouped count and Mark all read", async () => {
    handler = (url) =>
      url.pathname.endsWith("/read") ? { json: { ok: true, count: 0 } } : { json: { items: [item(1, { count: 3 })], nextCursor: null } };
    mount(<InboxPage />);
    expect(await screen.findByText("×3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === "/notifications/read" && JSON.stringify(c.body) === '{"all":true}')).toBe(true),
    );
  });
  it("has an empty state", async () => {
    handler = () => ({ json: { items: [], nextCursor: null } });
    mount(<InboxPage />);
    expect(await screen.findByText(/Nothing yet/)).toBeTruthy();
  });
  it("asks to sign in on a 401, and offers retry on an error", async () => {
    handler = () => ({ status: 401, json: { error: { code: "unauthorized", message: "Sign in" } } });
    const a = mount(<InboxPage />);
    expect(await screen.findByText(/Sign in to see your notifications/)).toBeTruthy();
    a.unmount();
    handler = () => ({ status: 500, json: {} });
    mount(<InboxPage />);
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  });
  it("loads the next page", async () => {
    handler = (url) =>
      url.searchParams.get("cursor")
        ? { json: { items: [item(9, { title: "Older result" })], nextCursor: null } }
        : { json: { items: [item(1)], nextCursor: "5:1" } };
    mount(<InboxPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Older" }));
    expect(await screen.findByText("Older result")).toBeTruthy();
  });
});

describe("PrefsPage", () => {
  const prefsReply = (over: Record<string, unknown> = {}) => ({
    settings: SETTINGS,
    overrides: [],
    muted: [],
    newVaultModes: ["off", "first_of_day", "hourly_digest"],
    kinds: KINDS,
    pushAvailable: false,
    ...over,
  });
  it("shows the kind grid with defaults, and locks in-app for required kinds", async () => {
    handler = () => ({ json: prefsReply() });
    mount(<PrefsPage />);
    const required = (await screen.findByLabelText("In app for Your result is ready")) as HTMLInputElement;
    expect(required.checked).toBe(true);
    expect(required.disabled).toBe(true);
    expect((screen.getByLabelText("Alert for Your result is ready") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Alert for New posts in communities") as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText(/coming when we have our own domain/)).toBeTruthy();
  });
  it("saves one switch as one override", async () => {
    handler = (_url, init) => (init.method === "PUT" ? { json: { ok: true } } : { json: prefsReply() });
    mount(<PrefsPage />);
    fireEvent.click(await screen.findByLabelText("Alert for New posts in communities"));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ prefs: [{ kind: "community_post", channel: "push", enabled: true }] }),
    );
  });
  it("turns quiet hours on with a default window and this device's offset", async () => {
    handler = (_url, init) => (init.method === "PUT" ? { json: { ok: true } } : { json: prefsReply() });
    mount(<PrefsPage />);
    fireEvent.click(await screen.findByRole("switch", { name: "Quiet hours" }));
    await waitFor(() => {
      const put = calls.find((c) => c.method === "PUT")?.body as { settings: Record<string, unknown> };
      expect(put.settings.quietStart).toBe(22 * 60);
      expect(put.settings.quietEnd).toBe(8 * 60);
      expect(put.settings.tzOffset).toBe(0 - new Date().getTimezoneOffset());
    });
  });
  it("pauses for 24 hours", async () => {
    handler = (url) => (url.pathname.endsWith("/pause") ? { json: { pausedUntil: 1 } } : { json: prefsReply() });
    mount(<PrefsPage />);
    fireEvent.click(await screen.findByRole("switch", { name: /Pause alerts/ }));
    await waitFor(() => expect(calls.find((c) => c.path === "/notifications/pause")?.body).toEqual({ hours: 24 }));
  });
  it("hides the device-alerts section while web_push is off, and explains an unsupported browser when on", async () => {
    handler = () => ({ json: prefsReply() });
    const a = mount(<PrefsPage />);
    await screen.findByText("What you get");
    expect(screen.queryByText("Alerts on this device")).toBeNull();
    a.unmount();
    setFlagOverrides({ notifications: true, web_push: true });
    handler = (url) => (url.pathname.endsWith("/push/key") ? { json: { enabled: true, publicKey: "k" } } : { json: prefsReply() });
    mount(<PrefsPage />);
    expect(await screen.findByText("Alerts on this device")).toBeTruthy();
    // jsdom has no PushManager.
    expect(await screen.findByText(/can't show alerts when Safecrack is closed/)).toBeTruthy();
  });
  it("shows an error note when saving fails", async () => {
    handler = (_url, init) => (init.method === "PUT" ? { status: 500, json: {} } : { json: prefsReply() });
    mount(<PrefsPage />);
    fireEvent.click(await screen.findByLabelText("Alert for New posts in communities"));
    expect(await screen.findByText(/Couldn't save that change/)).toBeTruthy();
  });
});
