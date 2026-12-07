// Secret rotation windows: the previous NONCE_SECRET and HELIUS_WEBHOOK_SECRET are accepted next
// to the new one while *_PREVIOUS is set, and stop working when it is removed.
import { describe, expect, it } from "vitest";
import { checkNonce, makeNonce } from "../../src/auth/nonce";
import { checkWithEither, matchesEither } from "../../src/security/rotation";
import { callWith } from "./helpers";

const fields = {
  address: "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti",
  domain: "safecrack.test",
  uri: "https://safecrack.test",
  issuedAt: "2026-12-07T00:00:00.000Z",
  expirationTime: "2026-12-07T00:10:00.000Z",
};

describe("rotation helpers", () => {
  it("matchesEither accepts the current or previous secret and nothing else", async () => {
    expect(await matchesEither("new", "new", "old")).toBe(true);
    expect(await matchesEither("old", "new", "old")).toBe(true);
    expect(await matchesEither("old", "new", undefined)).toBe(false);
    expect(await matchesEither(undefined, "new", "old")).toBe(false);
    expect(await matchesEither("x", undefined, undefined)).toBe(false);
  });

  it("a nonce made under the old secret still checks during the window, not after", async () => {
    const nonce = await makeNonce("old-secret", fields);
    const check = (current: string, previous?: string) =>
      checkWithEither(current, previous, (s) => checkNonce(s, nonce, fields));
    expect(await check("new-secret", "old-secret")).toBe(true);
    expect(await check("new-secret")).toBe(false);
    expect(await check("old-secret")).toBe(true);
  });
});

describe("Helius webhook secret window", () => {
  const hook = (authorization: string, previous?: string) =>
    callWith(
      "/api/v1/internal/helius",
      { HELIUS_WEBHOOK_SECRET: "new-hook", HELIUS_WEBHOOK_SECRET_PREVIOUS: previous },
      { body: [], headers: { authorization } },
    );

  it("takes both secrets while the previous one is set, and only the new one after", async () => {
    expect((await hook("new-hook", "old-hook")).status).toBe(200);
    expect((await hook("old-hook", "old-hook")).status).toBe(200);
    expect((await hook("old-hook")).status).toBe(401);
    expect((await hook("wrong", "old-hook")).status).toBe(401);
  });
});
