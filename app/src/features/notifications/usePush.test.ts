import { describe, expect, it } from "vitest";
import { pushStateFrom, urlBase64ToUint8Array } from "./usePush";

const base = {
  supported: true,
  ios: false,
  installed: false,
  serverOn: true,
  permission: "default" as const,
  subscribed: false,
  hadSubscription: false,
};

describe("pushStateFrom", () => {
  it("is off when everything is ready but nothing is subscribed", () => {
    expect(pushStateFrom(base)).toBe("off");
  });
  it("is on with a subscription and permission", () => {
    expect(pushStateFrom({ ...base, permission: "granted", subscribed: true })).toBe("on");
  });
  it("is expired when we subscribed before and the browser lost it", () => {
    expect(pushStateFrom({ ...base, permission: "granted", hadSubscription: true })).toBe("expired");
  });
  it("is blocked when the player denied the prompt", () => {
    expect(pushStateFrom({ ...base, permission: "denied" })).toBe("blocked");
  });
  it("asks iPhone users to install first, even when push exists", () => {
    expect(pushStateFrom({ ...base, ios: true, installed: false })).toBe("needs-install");
    expect(pushStateFrom({ ...base, ios: true, installed: true })).toBe("off");
  });
  it("is unsupported without Web Push, and unavailable when the server has it off", () => {
    expect(pushStateFrom({ ...base, supported: false })).toBe("unsupported");
    expect(pushStateFrom({ ...base, serverOn: false })).toBe("unavailable");
  });
  it("is not on when permission was revoked but a stale subscription remains", () => {
    expect(pushStateFrom({ ...base, permission: "denied", subscribed: true })).toBe("blocked");
  });
});

describe("urlBase64ToUint8Array", () => {
  it("decodes a VAPID key (65 bytes, starts with 0x04)", () => {
    const bytes = new Uint8Array(65).fill(7);
    bytes[0] = 4;
    const b64url = btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect([...urlBase64ToUint8Array(b64url)]).toEqual([...bytes]);
  });
});
