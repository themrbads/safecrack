import { describe, expect, it } from "vitest";
import { CHAT_LIMITS, parseRoomId, roomIdFor } from "./chat";

const A = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const B = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

describe("roomIdFor", () => {
  it.each([
    ["global", undefined, "global"],
    ["vault", A, `vault:${A}`],
    ["asset", "sol", "asset:SOL"],
    ["tournament", "t-42", "tournament:t-42"],
    ["community", "sol", "community:sol"],
    ["group", "g_1", "group:g_1"],
    ["team", "k3m9x2", "team:k3m9x2"],
    ["dm", "0123456789abcdef01234567", "dm:0123456789abcdef01234567"],
  ] as const)("%s %s → %s", (kind, ref, id) => {
    expect(roomIdFor(kind, ref)).toBe(id);
    expect(parseRoomId(id)?.kind).toBe(kind);
  });

  it.each([
    ["vault", "not a pool"],
    ["vault", undefined],
    ["asset", "S"],
    ["group", "a:b"],
    ["team", "a:b"],
    ["team", undefined],
    ["group", "x".repeat(65)],
    ["dm", A],
    ["dm", `${A}:${B}`], // a pair of wallets is not a room ref any more
    ["dm", "0123456789ABCDEF01234567"],
    ["dm", "0123456789abcdef0123456"],
  ] as const)("refuses %s %s", (kind, ref) => {
    expect(() => roomIdFor(kind, ref)).toThrow();
  });

  it("parses only ids it would make", () => {
    expect(parseRoomId(`dm:${A}:${B}`)).toBeNull(); // the old, wallet-bearing id
    expect(parseRoomId("asset:sol")).toBeNull(); // lower case
    expect(parseRoomId("lobby:1")).toBeNull();
    expect(parseRoomId("global:x")).toBeNull();
  });

  it("names no wallet in a DM id, and the limits hold the budget numbers", () => {
    expect(roomIdFor("dm", "0123456789abcdef01234567")).not.toContain(A);
    expect(CHAT_LIMITS.dmKeep).toBe(2000);
    expect(CHAT_LIMITS.groupKeep).toBe(3000);
    expect(CHAT_LIMITS.maxFrameBytes).toBe(4096);
  });
});
