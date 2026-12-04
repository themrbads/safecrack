import { describe, expect, it } from "vitest";
import { doNotTrack, isFlagOn, setFlagOverrides } from "./analytics";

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
