import { describe, expect, it } from "vitest";
import { dmMembers, parseRoomId, roomIdFor } from "./chat";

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
    ["dm", `${B}:${A}`, `dm:${A}:${B}`],
    ["dm", `${A}:${B}`, `dm:${A}:${B}`],
  ] as const)("%s %s → %s", (kind, ref, id) => {
    expect(roomIdFor(kind, ref)).toBe(id);
    expect(parseRoomId(id)?.kind).toBe(kind);
  });

  it.each([
    ["vault", "not a pool"],
    ["vault", undefined],
    ["asset", "S"],
    ["group", "a:b"],
    ["group", "x".repeat(65)],
    ["dm", A],
    ["dm", `${A}:${A}`],
    ["dm", `${A}:${B}:${A}`],
  ] as const)("refuses %s %s", (kind, ref) => {
    expect(() => roomIdFor(kind, ref)).toThrow();
  });

  it("parses only ids it would make", () => {
    expect(parseRoomId(`dm:${B}:${A}`)).toBeNull(); // unsorted
    expect(parseRoomId("asset:sol")).toBeNull(); // lower case
    expect(parseRoomId("lobby:1")).toBeNull();
    expect(parseRoomId("global:x")).toBeNull();
    expect(dmMembers(`dm:${A}:${B}`)).toEqual([A, B]);
    expect(dmMembers("global")).toBeNull();
  });
});
