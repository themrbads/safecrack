import { describe, expect, it, vi } from "vitest";
import { ANALYTICS_EVENT_PROPS, FORBIDDEN_PROP } from "@safecrack/shared";
import { buildFlags, doNotTrack, EVENTS, isFlagOn, setFlagOverrides, trackProps } from "./analytics";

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

describe("events from the analytics workstream", () => {
  const listed = Object.keys(ANALYTICS_EVENT_PROPS);

  it("are all in the event list", () => {
    for (const e of listed) expect(EVENTS).toContain(e);
  });

  it("allow no property that could hold a wallet, handle, text or question", () => {
    for (const [event, props] of Object.entries(ANALYTICS_EVENT_PROPS)) {
      for (const key of props) expect(FORBIDDEN_PROP.test(key), `${event}.${key}`).toBe(false);
    }
  });

  it("drop every property that is not listed, and long strings are cut", () => {
    const sent = trackProps("assistant_asked", {
      bucket: "my_stats",
      question: "how did wallet 4wfx do?",
      wallet: "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti",
      handle: "@someone",
      text: "hello",
    });
    expect(sent).toEqual({ bucket: "my_stats" });
    const cut = trackProps("community_joined", { join_mode: "x".repeat(200), from: "discover", wallet: "w" });
    expect(String(cut?.join_mode).length).toBe(40);
    expect(cut).not.toHaveProperty("wallet");
  });

  it("leave the older events alone", () => {
    expect(trackProps("ticket_failed", { reason: "x", round: 3 })).toEqual({ reason: "x", round: 3 });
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
