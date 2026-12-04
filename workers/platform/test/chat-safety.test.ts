// chat against moderation's real safety contract (src/safety): block hook, guidelines gate,
// sanctions, and the scope policies chat registers for "dm" and "group".
import { env } from "cloudflare:workers";
import { dmRef, roomIdFor } from "@safecrack/shared/chat";
import { describe, expect, it } from "vitest";
import { chatRoom } from "../src/chat/access";
import { scopePolicy } from "../src/safety";
import { clearAccountCaches } from "../src/safety/accounts";
import { addBlock } from "../src/safety/blocks";
import { clearGraphCache } from "../src/social/graph";
import { connectApi, say, until, user, wrap, type User } from "./chat-helpers";
import { api } from "./helpers";
import { sanction } from "./safety-helpers";

let ip = 10;
async function sock(room: string, u: User) {
  const res = await connectApi(room, u, { "cf-connecting-ip": `203.0.115.${++ip % 250}` });
  expect(res.status).toBe(101);
  const c = wrap(res.webSocket as WebSocket);
  await c.resume();
  return c;
}
async function everyone(w: string) {
  await env.DB.prepare(
    "INSERT INTO privacy_settings (wallet, dm, updated_at) VALUES (?, 'everyone', 1) ON CONFLICT (wallet) DO UPDATE SET dm = 'everyone'",
  )
    .bind(w)
    .run();
  clearGraphCache();
}
const openDm = async (me: User, other: string) =>
  (
    (await (await api(`/api/v1/chat/dm/${other}`, { cookie: me.cookie })).json()) as {
      room: string;
    }
  ).room;

describe("chat with the real safety contract", () => {
  it("registers closed-by-default scopes: dm is unreadable through the policy, groups need membership", async () => {
    expect(await scopePolicy("dm").canRead(env, "anyone", undefined)).toBe(false);
    expect(await scopePolicy("group").canRead(env, "nobody", "no-such-group")).toBe(false);
  });

  it("a real block (addBlock) removes the DM, closes sockets and refuses a new one", async () => {
    const a = await user();
    const b = await user();
    await everyone(b.wallet);
    const room = await openDm(a, b.wallet);
    const ca = await sock(room, a);
    expect(await addBlock(env, b.wallet, a.wallet, 1)).toBe(true);
    await until(() => ca.closed() !== null);
    expect(ca.closed()).toBe(4003);
    // Both ways look the same as a missing user.
    for (const [me, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const res = await api(`/api/v1/chat/dm/${other.wallet}`, { cookie: me.cookie });
      expect(res.status).toBe(404);
    }
    expect(await addBlock(env, b.wallet, a.wallet, 2)).toBe(false); // hook reruns, nothing breaks
  });

  it("answers a send without accepted guidelines with the guidelines error and stores nothing", async () => {
    const a = await user();
    await env.DB.prepare("DELETE FROM safety_acceptances WHERE wallet = ?").bind(a.wallet).run();
    clearAccountCaches();
    const c = await sock("global", a);
    say(c, "hello");
    await until(() => c.of("error").length === 1);
    expect(c.of("error")[0]).toMatchObject({ code: "guidelines" });
    expect(await chatRoom(env, "global").getMessage(1, false)).toBeNull();
  });

  it("a muted wallet can read but its sends are refused as sanctioned", async () => {
    const a = await user();
    await sanction(a.wallet, "global", "mute");
    const c = await sock("global", a);
    say(c, "can anyone hear me");
    await until(() => c.of("error").length === 1);
    expect(c.of("error")[0]).toMatchObject({ code: "sanctioned" });
  });

  it("an accepted DM request still needs the other side not to be blocked", async () => {
    const a = await user();
    const b = await user();
    await addBlock(env, a.wallet, b.wallet, 1);
    const res = await api(`/api/v1/chat/dm/${b.wallet}/request`, {
      cookie: a.cookie,
      body: { text: "hi" },
    });
    expect(res.status).toBe(404);
    expect(roomIdFor("dm", dmRef(a.wallet, b.wallet))).toContain("dm:");
  });
});
