import { describe, expect, it, vi } from "vitest";
import { buildFlags, doNotTrack, isFlagOn, setFlagOverrides } from "./analytics";

describe("doNotTrack", () => {
  it("honours Do Not Track and Global Privacy Control", () => {
    expect(doNotTrack({ doNotTrack: "1" } as unknown as Navigator)).toBe(true);
    expect(doNotTrack({ globalPrivacyControl: true } as unknown as Navigator)).toBe(true);
    expect(doNotTrack({ doNotTrack: null } as unknown as Navigator)).toBe(false);
  });
});

describe("flags", () => {
  it("are off without PostHog unless overridden in this browser", () => {
    setFlagOverrides({});
    expect(isFlagOn("wallet-connect")).toBe(false);
    setFlagOverrides({ "wallet-connect": true });
    expect(isFlagOn("wallet-connect")).toBe(true);
    setFlagOverrides({});
  });
});

describe("build flags", () => {
  it("reads a comma list", () => {
    expect([...buildFlags(" turnstile, chat ,")]).toEqual(["turnstile", "chat"]);
    expect(buildFlags(undefined).size).toBe(0);
  });

  it("turn a flag on for everyone, but a local override still wins", () => {
    vi.stubEnv("VITE_DEFAULT_FLAGS", "turnstile");
    setFlagOverrides({});
    expect(isFlagOn("turnstile")).toBe(true);
    expect(isFlagOn("chat")).toBe(false);
    setFlagOverrides({ turnstile: false });
    expect(isFlagOn("turnstile")).toBe(false);
    setFlagOverrides({});
    vi.unstubAllEnvs();
  });
});
