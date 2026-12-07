// Digest, trending strip, ask-the-board search and the moderator row against a fake Worker.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setFlagOverrides } from "../../lib/analytics";
import { AskSearch } from "./AskSearch";
import { DigestCard } from "./DigestCard";
import { ModAiRow, useAiNotes } from "./ModAiRow";
import { TrendingStrip } from "./TrendingStrip";

vi.mock("../../lib/auth", async (real) => ({
  ...(await real<typeof import("../../lib/auth")>()),
  accountBase: () => "https://api.test/api/v1",
}));

type Reply = { status?: number; json: unknown };
let handler: (url: URL, init: RequestInit) => Reply;
const calls: { method: string; path: string; body: unknown }[] = [];
const now = Math.floor(Date.now() / 1000);

const mount = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => {
  calls.length = 0;
  setFlagOverrides({ ai_community: true, ai_moderation: true });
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
      return new Response(JSON.stringify(r.json), { status: r.status ?? 200 });
    }),
  );
});
afterEach(() => {
  setFlagOverrides({});
  vi.unstubAllGlobals();
});

const digest = {
  scope: "community:c1",
  kind: "community",
  source: "template",
  headline: "A busy day for the SOL calls",
  bullets: ["Most posts were about the 15 minute vault."],
  posts: 12,
  newMembers: 2,
  events: 1,
  announcements: 0,
  updatedAt: now - 3 * 3600,
};

describe("DigestCard", () => {
  it("shows the headline, the source and how old it is", async () => {
    handler = () => ({ json: { digest } });
    mount(<DigestCard slug="solo" />);
    expect(await screen.findByText("A busy day for the SOL calls")).toBeTruthy();
    expect(screen.getByText(/Summarised from 12 public posts, updated 3 h ago/)).toBeTruthy();
    expect(screen.getByText("Template")).toBeTruthy();
  });
  it("says there is nothing to summarise yet", async () => {
    handler = () => ({ json: { digest: null } });
    mount(<DigestCard slug="solo" />);
    expect(await screen.findByText("Nothing to summarise yet")).toBeTruthy();
  });
  it("renders nothing for 404 and while the flag is off", async () => {
    handler = () => ({ status: 404, json: { error: { message: "Community not found" } } });
    const a = mount(<DigestCard slug="private-one" />);
    await waitFor(() => expect(calls.length).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(a.container.textContent).toBe("");
    a.unmount();
    setFlagOverrides({ ai_community: false });
    const b = mount(<DigestCard slug="solo" />);
    expect(b.container.textContent).toBe("");
    expect(calls.length).toBe(1);
  });
});

describe("TrendingStrip", () => {
  it("shows terms and the model's label only when there is one", async () => {
    handler = () => ({
      json: {
        scope: "public",
        day: "2026-01-01",
        topics: [
          { term: "lock window", posts: 5, label: "Lock timing", blurb: "People compare when they lock." },
          { term: "btc", posts: 3 },
        ],
      },
    });
    mount(<TrendingStrip />);
    expect(await screen.findByText("lock window · 5")).toBeTruthy();
    expect(screen.getByText("btc · 3")).toBeTruthy();
    expect(screen.getByText("Lock timing")).toBeTruthy();
  });
  it("renders nothing when there are no topics", async () => {
    handler = () => ({ json: { scope: "public", day: "d", topics: [] } });
    const { container } = mount(<TrendingStrip />);
    await waitFor(() => expect(calls.length).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe("");
  });
});

const post = (id: string) => ({
  id,
  author: {
    wallet: "W1",
    handle: "p1",
    displayName: null,
    avatar: "ring-0",
    walletHidden: false,
    private: false,
    hideFromBoards: false,
    href: "/u/p1",
  },
  mine: false,
  scope: "public",
  rootId: id,
  parentId: null,
  depth: 0,
  replyTo: null,
  quoteId: null,
  body: `Body of ${id}`,
  media: [],
  ticket: null,
  round: null,
  replyCount: 0,
  commentCount: 0,
  reactionCount: 0,
  reactions: {},
  repostCount: 0,
  createdAt: now,
  editedAt: null,
  state: "ok",
  my: null,
});

describe("AskSearch", () => {
  const ask = (q: string) => {
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: q } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  };
  const answer = (path: string): Reply => (path === "/me" ? { json: { wallet: "W9" } } : { json: {} });

  it("posts the question and lists the posts with the search mode", async () => {
    handler = (u) =>
      u.pathname.endsWith("/ask-search")
        ? { json: { mode: "semantic", items: [post("a1"), post("a2")], remaining: 19 } }
        : answer(u.pathname);
    mount(<AskSearch />);
    ask("what about btc calls");
    expect(await screen.findByText("Body of a1")).toBeTruthy();
    expect(screen.getByText("meaning search")).toBeTruthy();
    expect(screen.getByText("19 left today")).toBeTruthy();
    expect(calls.find((c) => c.path === "/discussions/ask-search")?.body).toEqual({ q: "what about btc calls" });
  });
  it("labels the keyword fallback and shows an empty result kindly", async () => {
    handler = (u) => (u.pathname.endsWith("/ask-search") ? { json: { mode: "keyword", items: [], remaining: 18 } } : answer(u.pathname));
    mount(<AskSearch />);
    ask("zzzz");
    expect(await screen.findByText("No posts match that")).toBeTruthy();
    expect(screen.getByText("keyword search")).toBeTruthy();
  });
  it("429 reads as the daily cap, not an error", async () => {
    handler = (u) => (u.pathname.endsWith("/ask-search") ? { status: 429, json: { error: { message: "Too many" } } } : answer(u.pathname));
    mount(<AskSearch />);
    ask("anything");
    expect(await screen.findByText(/You've used today's 20 searches/)).toBeTruthy();
    expect(screen.queryByText("Couldn't search just now")).toBeNull();
  });
  it("a server failure shows Try again", async () => {
    handler = (u) => (u.pathname.endsWith("/ask-search") ? { status: 500, json: {} } : answer(u.pathname));
    mount(<AskSearch />);
    ask("anything");
    expect(await screen.findByText("Couldn't search just now")).toBeTruthy();
  });
  it("renders nothing when the flag is off", () => {
    setFlagOverrides({ ai_community: false });
    handler = () => ({ json: {} });
    const { container } = mount(<AskSearch />);
    expect(container.textContent).toBe("");
  });
});

const note = { kind: "post", id: "p1", labels: ["spam"], why: "Looks like repeated promotion. A moderator decides.", verdict: null };
function Harness() {
  const notes = useAiNotes([
    { targetKind: "post", targetId: "p1" },
    { targetKind: "post", targetId: "p2" },
  ]);
  return (
    <>
      <ModAiRow note={notes.get("post:p1")} />
      <ModAiRow note={notes.get("post:p2")} />
    </>
  );
}

describe("ModAiRow", () => {
  it("loads notes in one batch, shows labels and why, and nothing for items without a note", async () => {
    handler = () => ({ json: { notes: [note] } });
    mount(<Harness />);
    expect(await screen.findByText("Spam")).toBeTruthy();
    expect(screen.getByText(/repeated promotion/)).toBeTruthy();
    expect(screen.getAllByText("Why this was held")).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(decodeURIComponent(calls[0]?.path ?? "")).toBe("/admin/moderation/ai-notes");
  });
  it("posts the verdict and marks it", async () => {
    handler = (u) => (u.pathname.endsWith("/ai-feedback") ? { json: { ok: true } } : { json: { notes: [note] } });
    mount(<Harness />);
    fireEvent.click(await screen.findByRole("button", { name: "Hold was wrong" }));
    expect(await screen.findByText("Marked wrong")).toBeTruthy();
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ kind: "post", id: "p1", verdict: "wrong" });
    expect(screen.getByRole("button", { name: "Hold was wrong" }).getAttribute("aria-pressed")).toBe("true");
  });
  it("renders nothing while the flag is off, with no request", () => {
    setFlagOverrides({ ai_moderation: false });
    handler = () => ({ json: { notes: [note] } });
    const { container } = mount(<Harness />);
    expect(container.textContent).toBe("");
    expect(calls).toHaveLength(0);
  });
});
