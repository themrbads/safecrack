import { describe, expect, it } from "vitest";
import { errorText, resolveApi } from "./api";

describe("resolveApi", () => {
  const base = { link: null, stored: null, env: undefined, origin: "https://safecrack.example", worker: false };
  it("prefers a ?api= link, then a stored one, then the build setting", () => {
    expect(resolveApi({ ...base, link: "https://a.test/", stored: "https://b.test", env: "https://c.test" })).toBe("https://a.test");
    expect(resolveApi({ ...base, stored: "https://b.test", env: "https://c.test" })).toBe("https://b.test");
    expect(resolveApi({ ...base, env: "https://c.test" })).toBe("https://c.test");
  });
  it("uses the same origin when the Worker serves the app, else the local server", () => {
    expect(resolveApi({ ...base, worker: true })).toBe("https://safecrack.example/api/v1/game");
    expect(resolveApi(base)).toBe("http://localhost:8787");
  });
});

describe("errorText", () => {
  it("reads both error shapes", () => {
    expect(errorText({ error: { code: "round_locked", message: "RoundLocked" } }, 409)).toBe("RoundLocked");
    expect(errorText({ error: "Faucet is dry" }, 500)).toBe("Faucet is dry");
    expect(errorText(null, 502)).toBe("Server error 502");
  });
});
