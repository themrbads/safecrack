import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/turnstile", () => ({
  humanCheckOn: vi.fn(() => true),
  getHumanToken: vi.fn(async () => "tok"),
}));
vi.mock("../../lib/auth", () => ({ accountBase: () => "https://api.test/api/v1" }));

import { getHumanToken, humanCheckOn } from "../../lib/turnstile";
import { AssistantError, assistantApi, failureText } from "./api";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ answer: "ok" }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.mocked(humanCheckOn).mockReturnValue(true);
  vi.mocked(getHumanToken).mockClear();
});
afterEach(() => vi.unstubAllGlobals());

const sentBody = () => JSON.parse(fetchMock.mock.calls[0]?.[1].body as string);

describe("assistantApi.ask", () => {
  it("sends no token for a signed-in player", async () => {
    await assistantApi.ask("How does a vault work?");
    expect(getHumanToken).not.toHaveBeenCalled();
    expect(sentBody()).toEqual({ question: "How does a vault work?" });
  });

  it("sends an assistant token for a visitor when the check is on", async () => {
    await assistantApi.ask("How does a vault work?", true);
    expect(getHumanToken).toHaveBeenCalledWith("assistant");
    expect(sentBody()).toEqual({ question: "How does a vault work?", turnstile: "tok" });
  });

  it("skips the check when this build has none", async () => {
    vi.mocked(humanCheckOn).mockReturnValue(false);
    await assistantApi.ask("How does a vault work?", true);
    expect(getHumanToken).not.toHaveBeenCalled();
  });

  it("turns a failed human check into a 403 the page explains", async () => {
    vi.mocked(getHumanToken).mockRejectedValue(new Error("The human check didn't finish."));
    const e = await assistantApi.ask("hi", true).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AssistantError);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(failureText(e)).toMatch(/sign in/i);
  });
});
