import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rememberCode, storedCode } from "./referral";
import { ApiError, type Profile } from "../profiles/api";
import { referralHumanToken } from "./turnstile";
import { channels } from "./useShare";
import { walletPublic } from "./walletPublic";

describe("share channels", () => {
  it("offer the phone's share sheet only where the browser has one", () => {
    expect(channels({} as Navigator)).toEqual(["x", "telegram", "discord", "copy"]);
    expect(channels({ share: () => Promise.resolve() } as unknown as Navigator)[0]).toBe("native");
  });
});

describe("stored invite code", () => {
  beforeEach(() => localStorage.clear());

  it("keeps the first code for 30 days and refuses junk", () => {
    const t = 1_800_000_000_000;
    expect(rememberCode("<script>", t)).toBeNull();
    expect(storedCode(t)).toBeNull();
    expect(rememberCode("abcd2345", t)).toBe("ABCD2345");
    rememberCode("ZZZZ2345", t + 1000);
    expect(storedCode(t + 1000)).toBe("ABCD2345");
    expect(storedCode(t + 31 * 86_400_000)).toBeNull();
    rememberCode("ZZZZ2345", t + 31 * 86_400_000);
    expect(storedCode(t + 31 * 86_400_000)).toBe("ZZZZ2345");
  });
});

describe("referral human check", () => {
  afterEach(() => {
    window.turnstile = undefined;
  });

  it("asks for no token when the build has no site key", async () => {
    expect(await referralHumanToken("")).toBeUndefined();
  });

  it("renders the widget for the referral action and returns its token", async () => {
    const remove = vi.fn();
    const render = vi.fn((_el, opts) => {
      opts.callback("tok");
      return "w1";
    });
    window.turnstile = { render, remove };
    expect(await referralHumanToken("site-key")).toBe("tok");
    expect(render.mock.calls[0]?.[1]).toMatchObject({ sitekey: "site-key", action: "referral" });
    expect(remove).toHaveBeenCalledWith("w1");
    expect(document.body.children.length).toBe(0);
  });

  it("rejects when the challenge fails, so the code is kept for the next sign-in", async () => {
    window.turnstile = {
      render: (_el, opts) => {
        opts["error-callback"]();
        return "w2";
      },
      remove: () => {},
    };
    await expect(referralHumanToken("site-key")).rejects.toThrow("human check failed");
  });
});

describe("wallet in a shared link", () => {
  const profile = (walletHidden: boolean) => ({ walletHidden }) as Profile;

  it("goes in only when the profile says public, or no profile can exist", () => {
    expect(walletPublic({ profile: profile(false) })).toBe(true);
    expect(walletPublic({ profile: profile(true) })).toBe(false);
    for (const status of [0, 401, 404]) expect(walletPublic({ error: new ApiError("x", status) })).toBe(true);
  });

  it("stays out while the profile is loading or its check failed", () => {
    expect(walletPublic({})).toBe(false);
    expect(walletPublic({ error: new ApiError("x", 500) })).toBe(false);
    expect(walletPublic({ error: new Error("network") })).toBe(false);
  });
});
