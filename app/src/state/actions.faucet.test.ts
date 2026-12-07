import { beforeEach, describe, expect, it, vi } from "vitest";

const faucet = vi.fn();
const getHumanToken = vi.fn();
let checkOn = true;

vi.mock("../lib/chain", () => ({ faucet: (...a: unknown[]) => faucet(...a), buyTicket: vi.fn(), sendFeedback: vi.fn() }));
vi.mock("../lib/turnstile", async (orig) => ({
  ...(await orig<typeof import("../lib/turnstile")>()),
  humanCheckOn: () => checkOn,
  getHumanToken: () => getHumanToken(),
}));
vi.mock("./wallet", () => ({ activeSigner: () => ({ address: "Owner111" }) }));
vi.mock("./game", () => ({ currentState: vi.fn(), refresh: vi.fn(), useExpected: { getState: () => ({ set: vi.fn() }) } }));

const { claimFaucet } = await import("./actions");
const { useUi } = await import("./ui");

beforeEach(() => {
  faucet.mockReset();
  getHumanToken.mockReset();
  checkOn = true;
  useUi.setState({ funding: null, busy: false, toast: null });
});

describe("claimFaucet with the human check", () => {
  it("waits for a token and sends it with the faucet call", async () => {
    getHumanToken.mockResolvedValue("tok-1");
    faucet.mockResolvedValue({});
    await claimFaucet(true);
    expect(faucet).toHaveBeenCalledWith("Owner111", "tok-1");
    expect(useUi.getState().funding).toBe("done");
  });

  it("runs the check again when the Worker says it is missing, then succeeds", async () => {
    getHumanToken.mockResolvedValueOnce("stale").mockResolvedValueOnce("fresh");
    faucet.mockRejectedValueOnce(new Error("Complete the human check first")).mockResolvedValueOnce({});
    await claimFaucet(true);
    expect(faucet).toHaveBeenNthCalledWith(1, "Owner111", "stale");
    expect(faucet).toHaveBeenNthCalledWith(2, "Owner111", "fresh");
    expect(useUi.getState().funding).toBe("done");
  });

  it("gives up after one re-check and shows the Worker's words", async () => {
    getHumanToken.mockResolvedValue("t");
    faucet.mockRejectedValue(new Error("Complete the human check first"));
    await claimFaucet(true);
    expect(faucet).toHaveBeenCalledTimes(2);
    expect(useUi.getState().funding).toBe("failed: Complete the human check first");
  });

  it("does not re-check for other errors", async () => {
    getHumanToken.mockResolvedValue("t");
    faucet.mockRejectedValue(new Error("Too many requests"));
    await claimFaucet(true);
    expect(getHumanToken).toHaveBeenCalledTimes(1);
    expect(useUi.getState().funding).toBe("failed: Too many requests");
  });

  it("a check that fails (blocked script) says so, and the faucet is never called", async () => {
    getHumanToken.mockRejectedValue(new Error("The human check didn't finish. Check your connection and try again."));
    await claimFaucet();
    expect(faucet).not.toHaveBeenCalled();
    expect(useUi.getState().toast?.kind).toBe("bad");
    expect(useUi.getState().busy).toBe(false);
  });
});

describe("claimFaucet without the human check (staging, local)", () => {
  it("calls the faucet with no token and never asks for one", async () => {
    checkOn = false;
    faucet.mockResolvedValue({});
    await claimFaucet(true);
    expect(getHumanToken).not.toHaveBeenCalled();
    expect(faucet).toHaveBeenCalledWith("Owner111");
  });
});
