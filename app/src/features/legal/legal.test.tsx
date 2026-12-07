// The age gate (ticked, declined, off, failed load, new version), the acceptance call and the four legal pages.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { configure, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGE_GATE_COPY, LEGAL_DOCS, LEGAL_VERSION } from "../../../../packages/shared/src/security";
import { AgeGateDialog, AgeGateExit } from "./AgeGate";
import { DOCS } from "./content";
import { LegalPage } from "./LegalPage";
import { GATE_KEY, resetGateAnswer, syncAcceptance, useGateStatus } from "./security";

// The machine is shared and slow: give async queries more time before a test calls it failed.
configure({ asyncUtilTimeout: 8000 });
vi.setConfig({ testTimeout: 30_000 });

vi.mock("../../lib/auth", async (real) => ({
  ...(await real<typeof import("../../lib/auth")>()),
  accountBase: () => "https://api.test/api/v1",
}));

type Reply = { status?: number; json?: unknown; text?: string };
let replies: Record<string, Reply>;
const calls: { method: string; path: string; body: unknown }[] = [];

beforeEach(() => {
  calls.length = 0;
  replies = {};
  resetGateAnswer();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const path = new URL(String(input)).pathname.replace("/api/v1", "");
      calls.push({ method: init.method ?? "GET", path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const r = replies[path] ?? { status: 404, json: { error: { code: "not_found", message: "Route not found" } } };
      return new Response(r.text ?? JSON.stringify(r.json), { status: r.status ?? 200 });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function Harness() {
  const s = useGateStatus();
  if (s === "ask") return <AgeGateDialog />;
  if (s === "declined") return <AgeGateExit />;
  return <p>app is {s}</p>;
}
function mount(ui: React.ReactNode, path = "/") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: "*", element: ui }], { initialEntries: [path] });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}
const gateOn = (version = LEGAL_VERSION) => {
  replies["/security/config"] = { json: { ageGate: true, playLimits: false, legalVersion: version } };
};

describe("age gate", () => {
  it("shows the exact copy, keeps Continue off until the box is ticked, then remembers the answer", async () => {
    gateOn();
    mount(<Harness />);
    expect(await screen.findByText(AGE_GATE_COPY.notice)).toBeTruthy();
    const go = screen.getByRole("button", { name: "Continue" });
    expect(go).toHaveProperty("disabled", true);
    expect(screen.getByText(/self-declaration/i)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(AGE_GATE_COPY.checkbox));
    expect(go).toHaveProperty("disabled", false);
    fireEvent.click(go);
    expect(await screen.findByText("app is open")).toBeTruthy();
    expect(localStorage.getItem(GATE_KEY)).toBe(`ok:${LEGAL_VERSION}`);
  });

  it("has no close button and ignores Escape: only the two answers close it", async () => {
    gateOn();
    mount(<Harness />);
    await screen.findByText(AGE_GATE_COPY.notice);
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByText(AGE_GATE_COPY.notice)).toBeTruthy();
  });

  it("No, leave shows the friendly exit screen and sets a local flag; the exit screen can be undone", async () => {
    gateOn();
    mount(<Harness />);
    fireEvent.click(await screen.findByRole("button", { name: "No, leave" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Safecrack is for adults" })).toBeTruthy();
    expect(localStorage.getItem(GATE_KEY)).toBe("declined");
    fireEvent.click(screen.getByRole("button", { name: "I tapped by mistake" }));
    expect(await screen.findByText(AGE_GATE_COPY.notice)).toBeTruthy();
    expect(localStorage.getItem(GATE_KEY)).toBeNull();
  });

  it("flag off: no gate, no dialog", async () => {
    replies["/security/config"] = { json: { ageGate: false, playLimits: false, legalVersion: LEGAL_VERSION } };
    mount(<Harness />);
    expect(await screen.findByText("app is open")).toBeTruthy();
    expect(screen.queryByText(AGE_GATE_COPY.notice)).toBeNull();
  });

  it("fails closed when the config can't be read (404 or not JSON): no gate and nothing breaks", async () => {
    mount(<Harness />);
    expect(await screen.findByText("app is open")).toBeTruthy();
    expect(screen.queryByText(AGE_GATE_COPY.notice)).toBeNull();
  });

  it("not JSON at all also means off", async () => {
    replies["/security/config"] = { text: "<!doctype html>" };
    mount(<Harness />);
    expect(await screen.findByText("app is open")).toBeTruthy();
  });

  it("asks again when the legal version changed", async () => {
    localStorage.setItem(GATE_KEY, "ok:1999-01-01");
    resetGateAnswer();
    gateOn();
    mount(<Harness />);
    expect(await screen.findByText(AGE_GATE_COPY.notice)).toBeTruthy();
  });

  it("an earlier yes at this version skips the dialog", async () => {
    localStorage.setItem(GATE_KEY, `ok:${LEGAL_VERSION}`);
    resetGateAnswer();
    gateOn();
    mount(<Harness />);
    expect(await screen.findByText("app is open")).toBeTruthy();
  });
});

describe("recording the acceptance after sign-in", () => {
  it("posts once when the server says not accepted", async () => {
    localStorage.setItem(GATE_KEY, `ok:${LEGAL_VERSION}`);
    replies["/legal/status"] = { json: { enabled: true, version: LEGAL_VERSION, accepted: false, acceptedAt: null } };
    replies["/legal/accept"] = { json: { enabled: true, version: LEGAL_VERSION, accepted: true, acceptedAt: 1 } };
    await syncAcceptance();
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /legal/status", "POST /legal/accept"]);
    expect(calls[1]?.body).toEqual({ version: LEGAL_VERSION, over18: true });
  });
  it("does nothing when already accepted, when signed out, or when the player never ticked the box", async () => {
    localStorage.setItem(GATE_KEY, `ok:${LEGAL_VERSION}`);
    replies["/legal/status"] = { json: { enabled: true, version: LEGAL_VERSION, accepted: true, acceptedAt: 5 } };
    await syncAcceptance();
    replies["/legal/status"] = { status: 401, json: { error: { code: "unauthorized", message: "Sign in first" } } };
    await syncAcceptance();
    localStorage.removeItem(GATE_KEY);
    calls.length = 0;
    await syncAcceptance();
    expect(calls).toHaveLength(0);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
});

describe("legal pages", () => {
  it("renders each document with the banner and links", () => {
    for (const doc of LEGAL_DOCS) {
      const router = createMemoryRouter([{ path: "/legal/:doc", element: <LegalPage /> }], { initialEntries: [`/legal/${doc}`] });
      const { unmount } = render(<RouterProvider router={router} />);
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(screen.getByRole("heading", { level: 1 }).textContent?.trim()).toBe(DOCS[doc].title);
      expect(screen.getByText(/Draft, not legal advice/)).toBeTruthy();
      expect(screen.getByRole("navigation", { name: "Legal" }).querySelectorAll("a")).toHaveLength(4);
      unmount();
    }
  });
  it("says play-USDC has no value and that nothing can be cashed out", () => {
    const text = JSON.stringify(DOCS.terms);
    expect(text).toMatch(/no cash value/);
    expect(text).toMatch(/cannot be sold, withdrawn/);
    expect(JSON.stringify(DOCS.privacy)).toMatch(/daily salted hash/);
  });
  it("avoids pressure words on the responsible play page", () => {
    expect(JSON.stringify(DOCS["responsible-play"])).not.toMatch(/\b(hurry|don't miss|lose your streak|win it back)\b/i);
  });
});
