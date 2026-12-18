// The widget in jsdom: what it draws, what it asks for, who it talks to.
import { EMBED_DEFAULTS, type EmbedConfig, type EmbedPayload } from "@safecrack/shared/embed";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountWidget } from "./widget";

const NOW = 1_800_000_000;
const calls = [0, 1, 2, 3, 4].map((i) => ({ label: `Call ${i}`, yesPct: 40 + i * 10, hit: null }));
const payload = (o: Partial<NonNullable<EmbedPayload["vault"]>> = {}, extra: Partial<EmbedPayload> = {}): EmbedPayload => ({
  now: NOW,
  vault: { id: 7, state: "open", lockTs: NOW + 125, endTs: NOW + 1025, pot: 1240, ticketPrice: 5, tickets: 12, calls, winners: null, ...o },
  tournament: null,
  ...extra,
});

const respond = (body: unknown, init: ResponseInit = {}) =>
  Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init }));

let cleanup: (() => void) | undefined;
type Entries = { isIntersecting: boolean }[];
let io: ((e: Entries) => void) | undefined;

function stage(fetchImpl: () => Promise<Response>, cfg: Partial<EmbedConfig> = {}) {
  document.body.innerHTML = '<div id="root"></div>';
  const fetchMock = vi.fn((..._args: unknown[]) => fetchImpl());
  const parentPost = vi.fn((..._args: unknown[]) => {});
  const win = window as unknown as Record<string, unknown>;
  win.fetch = fetchMock;
  Object.defineProperty(win, "parent", { value: { postMessage: parentPost }, configurable: true });
  cleanup = mountWidget(document.getElementById("root") as HTMLElement, { ...EMBED_DEFAULTS, ...cfg });
  return { fetchMock, parentPost };
}
const flush = async () => {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW * 1000 });
  const win = window as unknown as Record<string, unknown>;
  win.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  win.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  win.IntersectionObserver = class {
    constructor(cb: (e: Entries) => void) {
      io = cb;
    }
    observe() {}
    disconnect() {}
  };
  win.requestAnimationFrame = (cb: () => void) => cb();
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the widget", () => {
  it("shows the pot, the state, the tickets and the five calls", async () => {
    const { fetchMock } = stage(() => respond(payload()));
    await flush();
    const text = document.body.textContent ?? "";
    expect(text).toContain("1,240.00");
    expect(text).toContain("Open");
    expect(text).toContain("12 tickets");
    expect(document.querySelectorAll(".w-call")).toHaveLength(5);
    expect(text).toContain("40% YES");
    expect(document.querySelector(".w-count")?.textContent).toBe("2:05");
    // Same-origin, no cookies sent.
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/v1/embed/vault?vault=current");
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ credentials: "omit" });
  });

  it("counts down on the second and flips to locked when the clock says so", async () => {
    stage(() => respond(payload({ lockTs: NOW + 3 })));
    await flush();
    expect(document.querySelector(".w-count")?.textContent).toBe("0:03");
    await vi.advanceTimersByTimeAsync(2000);
    expect(document.querySelector(".w-count")?.textContent).toBe("0:01");
    await vi.advanceTimersByTimeAsync(2000);
    expect(document.querySelector(".w-state")?.textContent).toBe("Locked");
    expect(document.body.textContent).toContain("waiting for the result");
  });

  it("uses the server clock when the visitor's is wrong", async () => {
    // The server says it is NOW + 1000, the visitor's clock says NOW: the vault locks 125 s after server time.
    stage(() => respond({ ...payload({ lockTs: NOW + 1125 }), now: NOW + 1000 }));
    await flush();
    expect(document.querySelector(".w-count")?.textContent).toBe("2:05");
  });

  it("shows how a settled vault ended, and refunds", async () => {
    stage(() => respond(payload({ state: "settled", winners: 2, calls: calls.map((c, i) => ({ ...c, hit: i % 2 === 0 })) })));
    await flush();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Settled");
    expect(text).toContain("2 tickets got all five");
    expect(text).toContain("✓ Right");
    expect(text).toContain("✗ Wrong");
    cleanup?.();
    stage(() => respond(payload({ state: "void" })));
    await flush();
    expect(document.body.textContent).toContain("Refunded");
    expect(document.body.textContent).toContain("tickets refunded");
  });

  it("says when the crowd is still too small, and when there is no vault yet", async () => {
    stage(() => respond(payload({ tickets: 2, calls: calls.map((c) => ({ ...c, yesPct: null })) })));
    await flush();
    expect(document.body.textContent).toContain("Crowd split shows from 5 tickets");
    expect(document.body.textContent).toContain("—");
    cleanup?.();
    stage(() => respond({ now: NOW, vault: null, tournament: null }));
    await flush();
    expect(document.body.textContent).toContain("No vault is open yet");
  });

  it("draws the tournament card when there is one", async () => {
    stage(() => respond(payload({}, { tournament: { name: "Weekend Cup", endsTs: NOW + 90_000, players: 41 } })));
    await flush();
    expect(document.querySelector(".w-tour")?.textContent).toContain("Weekend Cup");
    expect(document.querySelector(".w-tour")?.textContent).toContain("41 players");
  });

  it("puts a hostile brand in as text and the logo in as an image only", async () => {
    stage(() => respond(payload()), { brand: "<img src=x onerror=alert(1)>", logo: "https://a.test/l.png" });
    await flush();
    expect(document.querySelectorAll("img")).toHaveLength(1);
    expect(document.querySelector("img")?.getAttribute("src")).toBe("https://a.test/l.png");
    expect(document.querySelector(".w-brand")?.textContent).toBe("<img src=x onerror=alert(1)>");
  });

  it("links out in a new tab with ref=embed and the host, and never buys in the frame", async () => {
    stage(() => respond(payload()), { parent: "https://blog.test", host: "blog.test", ref: "friend-1" });
    await flush();
    const a = document.querySelector("a.w-cta") as HTMLAnchorElement;
    expect(a.target).toBe("_blank");
    expect(a.rel).toContain("noopener");
    expect(a.href).toBe(`${location.origin}/r/friend-1?ref=embed&host=blog.test`);
    expect(document.querySelectorAll("form, input, textarea")).toHaveLength(0);
  });

  it("tells only its own parent its height", async () => {
    // jsdom has no layout, so give the page a height to report.
    Object.defineProperty(document.documentElement, "scrollHeight", { value: 312, configurable: true });
    const { parentPost } = stage(() => respond(payload()), { parent: "https://blog.test" });
    await flush();
    expect(parentPost).toHaveBeenCalled();
    for (const [msg, target] of parentPost.mock.calls) {
      expect(target).toBe("https://blog.test");
      expect(msg).toMatchObject({ type: "safecrack:embed", height: 312 });
    }
    cleanup?.();
    const none = stage(() => respond(payload()));
    await flush();
    expect(none.parentPost).not.toHaveBeenCalled();
  });

  it("touches no cookie and no storage", async () => {
    const cookie = vi.spyOn(document, "cookie", "set");
    const cookieGet = vi.spyOn(document, "cookie", "get");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const getItem = vi.spyOn(Storage.prototype, "getItem");
    stage(() => respond(payload()));
    await flush();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(cookie).not.toHaveBeenCalled();
    expect(cookieGet).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(getItem).not.toHaveBeenCalled();
  });
});

describe("failure paths", () => {
  it("shows an error with a way to retry, keeps the last numbers, and recovers", async () => {
    let fail = false;
    const { fetchMock } = stage(() => (fail ? Promise.reject(new Error("down")) : respond(payload())));
    await flush();
    fail = true;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(document.querySelector(".w-msg")?.textContent).toContain("Cannot reach Safecrack");
    expect(document.body.textContent).toContain("1,240.00");
    fail = false;
    (document.querySelector(".w-msg button") as HTMLButtonElement).click();
    await flush();
    expect(document.querySelector(".w-msg")?.hasAttribute("hidden")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("backs off after failures", async () => {
    const { fetchMock } = stage(() => Promise.reject(new Error("down")));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(fetchMock).toHaveBeenCalledTimes(1); // first retry waits 20 s, not 10
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a 429 shows the rate-limit message and waits for Retry-After", async () => {
    const { fetchMock } = stage(() => respond({ error: { code: "rate_limited" } }, { status: 429, headers: { "retry-after": "40" } }));
    await flush();
    expect(document.body.textContent).toContain("Too many requests");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a 404 says the vault does not exist and 500 is an error", async () => {
    stage(() => respond({ error: { code: "not_found" } }, { status: 404 }), { vault: "999" });
    await flush();
    expect(document.body.textContent).toContain("That vault does not exist");
    cleanup?.();
    stage(() => respond({}, { status: 500 }));
    await flush();
    expect(document.body.textContent).toContain("Cannot reach Safecrack");
  });

  it("says when the visitor is offline", async () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    const { fetchMock } = stage(() => respond(payload()));
    await flush();
    expect(document.body.textContent).toContain("You are offline");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("polling discipline", () => {
  it("asks once per 10 s, not at all while hidden or scrolled away", async () => {
    const { fetchMock } = stage(() => respond(payload()));
    await flush();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    io?.([{ isIntersecting: false }]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    io?.([{ isIntersecting: true }]);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("pauses after ten idle minutes, and resumes on a click", async () => {
    const { fetchMock } = stage(() => respond(payload()));
    await flush();
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 11_000);
    const asked = fetchMock.mock.calls.length;
    expect(document.body.textContent).toContain("Paused to save bandwidth");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(asked);
    (document.querySelector(".w-msg button") as HTMLButtonElement).click();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(asked + 1);
  });
});

describe("languages and themes", () => {
  it("speaks the chosen language", async () => {
    stage(() => respond(payload()), { lang: "es" });
    await flush();
    expect(document.body.textContent).toContain("Bote");
    expect(document.body.textContent).toContain("Jugar en Safecrack");
    expect(document.documentElement.lang).toBe("es");
  });

  it("applies the accent through the style object with readable text on it", async () => {
    stage(() => respond(payload()), { accent: "#e0b04a", theme: "dark" });
    await flush();
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe("#e0b04a");
    expect(document.documentElement.style.getPropertyValue("--on-accent")).toBe("#000000");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("labels the frame and the bars for screen readers, and speaks only changes", async () => {
    stage(() => respond(payload()));
    await flush();
    expect(document.querySelector("main")?.getAttribute("aria-label")).toBe("Safecrack vault");
    expect(document.querySelector(".w-bar")?.getAttribute("aria-label")).toBe("Call 0: 40% YES");
    const status = document.querySelector('[role="status"]');
    expect(status?.textContent).toContain("Open");
    await vi.advanceTimersByTimeAsync(3000);
    expect(status?.textContent).toContain("Open"); // not re-announced every second
  });
});
