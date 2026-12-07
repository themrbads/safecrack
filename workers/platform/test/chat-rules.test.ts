import { env } from "cloudflare:workers";
import { roomIdFor } from "@safecrack/shared/chat";
import { describe, expect, it } from "vitest";
import { chatRoom } from "../src/chat/access";
import { ensureRoom } from "../src/chat/rooms";
import { messageAdapter } from "../src/chat/policies";
import { canRead, receiptsOn, scopeFor, writeRefusal, type AccessInput } from "../src/chat/rules";
import { connectRoom, say, until } from "./chat-helpers";
import { randomAddress } from "./helpers";

const base: AccessInput = {
  kind: "global",
  wallet: "w",
  status: "open",
  readOnly: false,
  member: null,
};
const member = (
  status: "active" | "request" | "invited" | "declined" | "removed",
  role = "member" as const,
) => ({ status, role });

describe("room rules table", () => {
  it.each([
    // kind, access, read, write refusal
    ["global signed out", { ...base, wallet: null }, true, "signed_out"],
    ["global signed in", base, true, null],
    ["global read-only, member", { ...base, readOnly: true }, true, "read_only"],
    ["global read-only, staff", { ...base, readOnly: true, staff: true }, true, null],
    ["vault open", { ...base, kind: "vault" }, true, null],
    [
      "vault locked",
      { ...base, kind: "vault", status: "locked", readOnly: true },
      true,
      "read_only",
    ],
    ["vault closed", { ...base, kind: "vault", status: "closed" }, false, "not_available"],
    ["asset signed out", { ...base, kind: "asset", wallet: null }, true, "signed_out"],
    [
      "tournament spectator",
      { ...base, kind: "tournament", policyWrite: false },
      true,
      "not_available",
    ],
    ["tournament participant", { ...base, kind: "tournament", policyWrite: true }, true, null],
    [
      "tournament announcements",
      { ...base, kind: "tournament", readOnly: true },
      true,
      "read_only",
    ],
    [
      "private community, non-member",
      { ...base, kind: "community", policyRead: false },
      false,
      "not_available",
    ],
    [
      "community member",
      { ...base, kind: "community", policyRead: true, policyWrite: true },
      true,
      null,
    ],
    // Team chat: the `team` scope policy (active roster) decides; closed until it registers.
    ["team non-member", { ...base, kind: "team", policyRead: false }, false, "not_available"],
    [
      "team signed out",
      { ...base, kind: "team", wallet: null, policyRead: false },
      false,
      "signed_out",
    ],
    ["team member", { ...base, kind: "team", policyRead: true, policyWrite: true }, true, null],
    [
      "team member removed mid-session",
      { ...base, kind: "team", policyRead: false, policyWrite: false },
      false,
      "not_available",
    ],
    ["group non-member", { ...base, kind: "group" }, false, "not_available"],
    [
      "group invited",
      { ...base, kind: "group", member: member("invited") },
      false,
      "not_available",
    ],
    ["group member", { ...base, kind: "group", member: member("active") }, true, null],
    [
      "group removed",
      { ...base, kind: "group", member: member("removed") },
      false,
      "not_available",
    ],
    [
      "group read-only, member",
      { ...base, kind: "group", readOnly: true, member: member("active") },
      true,
      "read_only",
    ],
    [
      "group read-only, admin",
      { ...base, kind: "group", readOnly: true, member: member("active", "admin" as never) },
      true,
      null,
    ],
    ["dm signed out", { ...base, kind: "dm", wallet: null }, false, "signed_out"],
    ["dm active", { ...base, kind: "dm", member: member("active") }, true, null],
    ["dm request recipient", { ...base, kind: "dm", member: member("request") }, true, "read_only"],
    ["dm declined", { ...base, kind: "dm", member: member("declined") }, false, "not_available"],
    [
      "dm closed",
      { ...base, kind: "dm", status: "closed", member: member("active") },
      false,
      "not_available",
    ],
  ] as [string, AccessInput, boolean, string | null][])("%s", (_n, a, read, refusal) => {
    expect(canRead(a)).toBe(read);
    expect(writeRefusal(a)).toBe(refusal);
  });

  it("receipts: DMs always, groups up to 20, never public rooms", () => {
    expect(receiptsOn("dm", 2)).toBe(true);
    expect(receiptsOn("group", 20)).toBe(true);
    expect(receiptsOn("group", 21)).toBe(false);
    expect(receiptsOn("global", 1)).toBe(false);
  });

  it("scopes: DMs share one scope; community and group carry their ref", () => {
    expect(scopeFor("global")).toEqual({ kind: "public" });
    expect(scopeFor("dm", "a:b")).toEqual({ kind: "dm" });
    expect(scopeFor("group", "g1")).toEqual({ kind: "group", id: "g1" });
    expect(scopeFor("community", "c1")).toEqual({ kind: "community", id: "c1" });
    expect(scopeFor("team", "k3m9x2")).toEqual({ kind: "team", id: "k3m9x2" });
  });
});

describe("message content adapter (moderation)", () => {
  it("describes, removes and restores a message through its room", async () => {
    const id = "asset:BTC";
    await ensureRoom(env, { kind: "asset", ref: "BTC" });
    const w = randomAddress();
    const c = await connectRoom(id, w);
    await c.resume();
    say(c, "report me");
    await until(() => c.of("msg").length === 1);
    const mid = c.of("msg")[0].id as string;
    expect(mid).toBe(`${id}#${c.of("msg")[0].seq}`);
    expect(await messageAdapter.describe({ ...env, FEATURE_CHAT: "off" }, mid)).toBeNull();
    expect(await messageAdapter.describe(env, mid)).toMatchObject({
      author: w,
      text: "report me",
      removed: false,
      scope: { kind: "public" },
    });
    await messageAdapter.remove(env, mid);
    await until(() => c.of("del").length === 1);
    expect(await messageAdapter.describe(env, mid)).toMatchObject({
      removed: true,
      text: "report me",
    });
    await messageAdapter.remove(env, mid); // idempotent
    await messageAdapter.restore(env, mid);
    expect(await messageAdapter.describe(env, mid)).toMatchObject({ removed: false });
    expect(await messageAdapter.describe(env, `${id}#99999`)).toBeNull();
    expect(await messageAdapter.describe(env, "garbage")).toBeNull();
    expect(roomIdFor("asset", "BTC")).toBe(id);
    expect(chatRoom(env, id)).toBeTruthy();
  });
});
