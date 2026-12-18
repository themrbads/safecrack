import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setFlagOverrides } from "./analytics";
import {
  HUMAN_CHECK_FAILED,
  REGISTER_ACTION,
  getHumanToken,
  humanCheckOn,
  needsFreshCheck,
  setHumanSlot,
  useHumanCheck,
} from "./turnstile";

type Opts = Record<string, (...a: unknown[]) => unknown> & { sitekey: string; action: string; appearance: string };

/** A fake window.turnstile: records renders, and lets the test answer each one. */
function fakeTurnstile() {
  const renders: Opts[] = [];
  const removed: string[] = [];
  window.turnstile = {
    render: vi.fn((_el: HTMLElement, o: Record<string, unknown>) => {
      renders.push(o as Opts);
      return `w${renders.length}`;
    }),
    remove: vi.fn((id: string) => void removed.push(id)),
  };
  return { renders, removed };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.stubEnv("VITE_TURNSTILE_SITE_KEY", "site-key");
  setFlagOverrides({ turnstile: true });
  setHumanSlot(document.createElement("div"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  setFlagOverrides({});
  setHumanSlot(null);
  delete window.turnstile;
});

describe("humanCheckOn", () => {
  it("needs both the key and the flag", () => {
    expect(humanCheckOn()).toBe(true);
    setFlagOverrides({});
    expect(humanCheckOn()).toBe(false);
    setFlagOverrides({ turnstile: true });
    vi.stubEnv("VITE_TURNSTILE_SITE_KEY", "");
    expect(humanCheckOn()).toBe(false);
  });
});

describe("getHumanToken", () => {
  it("renders an interaction-only widget for the faucet and resolves with its token", async () => {
    const { renders, removed } = fakeTurnstile();
    const p = getHumanToken();
    await tick();
    expect(useHumanCheck.getState().phase).toBe("checking");
    expect(renders[0]).toMatchObject({ sitekey: "site-key", action: "faucet", appearance: "interaction-only" });
    renders[0]?.callback?.("tok-1");
    await expect(p).resolves.toBe("tok-1");
    await tick();
    expect(removed).toEqual(["w1"]);
    expect(useHumanCheck.getState().phase).toBe("idle");
  });

  it("makes a token for the developer_register action when asked, which is what registration verifies", async () => {
    const { renders } = fakeTurnstile();
    const p = getHumanToken(REGISTER_ACTION);
    await tick();
    expect(REGISTER_ACTION).toBe("developer_register");
    expect(renders[0]).toMatchObject({ sitekey: "site-key", action: "developer_register" });
    renders[0]?.callback?.("tok-reg");
    await expect(p).resolves.toBe("tok-reg");
  });

  it("keeps a faucet check and a registration check apart", async () => {
    const { renders } = fakeTurnstile();
    const a = getHumanToken();
    const b = getHumanToken(REGISTER_ACTION);
    await tick();
    expect(renders.map((r) => r.action).sort()).toEqual(["developer_register", "faucet"]);
    for (const r of renders) r.callback?.(`tok-${r.action}`);
    await expect(Promise.all([a, b])).resolves.toEqual(["tok-faucet", "tok-developer_register"]);
  });

  it("shows the widget when Cloudflare needs a tap, and hides it again after", async () => {
    const { renders } = fakeTurnstile();
    const p = getHumanToken();
    await tick();
    renders[0]?.["before-interactive-callback"]?.();
    expect(useHumanCheck.getState().phase).toBe("needs-you");
    renders[0]?.["after-interactive-callback"]?.();
    expect(useHumanCheck.getState().phase).toBe("checking");
    renders[0]?.callback?.("tok");
    await p;
  });

  it("gets a fresh token each time, never the old one", async () => {
    const { renders } = fakeTurnstile();
    const a = getHumanToken();
    await tick();
    renders[0]?.callback?.("one");
    await a;
    const b = getHumanToken();
    await tick();
    expect(renders).toHaveLength(2);
    renders[1]?.callback?.("two");
    await expect(b).resolves.toBe("two");
  });

  it("two callers at once share one check", async () => {
    const { renders } = fakeTurnstile();
    const a = getHumanToken();
    const b = getHumanToken();
    await tick();
    expect(renders).toHaveLength(1);
    renders[0]?.callback?.("shared");
    await expect(Promise.all([a, b])).resolves.toEqual(["shared", "shared"]);
  });

  it.each(["error-callback", "timeout-callback", "expired-callback"])("fails in plain words on %s, and can be retried", async (cb) => {
    const { renders } = fakeTurnstile();
    const p = getHumanToken();
    await tick();
    expect(renders[0]?.[cb]?.()).toBe(true);
    await expect(p).rejects.toThrow(HUMAN_CHECK_FAILED);
    expect(useHumanCheck.getState().phase).toBe("idle");
    const again = getHumanToken();
    await tick();
    renders[1]?.callback?.("ok");
    await expect(again).resolves.toBe("ok");
  });

  it("fails when the widget cannot render", async () => {
    fakeTurnstile();
    vi.mocked(window.turnstile as NonNullable<typeof window.turnstile>).render.mockImplementationOnce(() => {
      throw new Error("bad sitekey");
    });
    await expect(getHumanToken()).rejects.toThrow(HUMAN_CHECK_FAILED);
  });

  it("fails after 90 s without a token", async () => {
    vi.useFakeTimers();
    try {
      fakeTurnstile();
      const p = getHumanToken();
      const seen = expect(p).rejects.toThrow(HUMAN_CHECK_FAILED);
      await vi.advanceTimersByTimeAsync(91_000);
      await seen;
    } finally {
      vi.useRealTimers();
    }
  });

  it("loads the script once, and again after a failed load", async () => {
    const added: HTMLScriptElement[] = [];
    const append = vi.spyOn(document.head, "appendChild").mockImplementation(((el: HTMLScriptElement) => {
      added.push(el);
      return el;
    }) as never);
    try {
      const first = getHumanToken();
      await tick();
      expect(added).toHaveLength(1);
      expect(added[0]?.src).toBe("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit");
      added[0]?.onerror?.(new Event("error"));
      await expect(first).rejects.toThrow(HUMAN_CHECK_FAILED);

      const second = getHumanToken();
      await tick();
      expect(added).toHaveLength(2);
      const { renders } = fakeTurnstile();
      added[1]?.onload?.(new Event("load"));
      await tick();
      renders[0]?.callback?.("late");
      await expect(second).resolves.toBe("late");
    } finally {
      append.mockRestore();
    }
  });
});

describe("needsFreshCheck", () => {
  it("matches what the Worker says for a missing or refused token only", () => {
    expect(needsFreshCheck("Complete the human check first")).toBe(true);
    expect(needsFreshCheck("Human check failed, try again")).toBe(true);
    expect(needsFreshCheck("Human check is unavailable, try again")).toBe(false);
    expect(needsFreshCheck("Too many requests")).toBe(false);
  });
});
