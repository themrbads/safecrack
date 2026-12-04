// A player who hides their wallet (profile wallet_visibility "hidden") must not be nameable by
// wallet in anything chat sends: frames, history, summaries, requests, groups, system lines,
// room ids and invite answers. One test per surface, each looking for the raw wallet string.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { clearGraphCache } from "../src/social/graph";
import { api } from "./helpers";
import { connectApi, hideWallet, say, until, user, wrap, type User } from "./chat-helpers";

let ip = 20;
async function sock(room: string, u: User | null) {
  const res = await connectApi(room, u, { "cf-connecting-ip": `203.0.116.${++ip % 250}` });
  expect(res.status).toBe(101);
  const c = wrap(res.webSocket as WebSocket);
  await c.resume();
  return c;
}
const post = (u: User, path: string, body: unknown = {}) =>
  api(`/api/v1/chat${path}`, { cookie: u.cookie, body });
async function everyone(w: string) {
  await env.DB.prepare(
    "INSERT INTO privacy_settings (wallet, dm, updated_at) VALUES (?, 'everyone', 1) ON CONFLICT (wallet) DO UPDATE SET dm = 'everyone'",
  )
    .bind(w)
    .run();
  clearGraphCache();
}
const text = async (res: Response) => JSON.stringify(await res.json());

describe("hidden wallets stay hidden", () => {
  it("public room: frames, typing, read, presence and signed-out history carry an alias, never the wallet", async () => {
    const ghost = await user();
    const handle = await hideWallet(ghost.wallet);
    const viewer = await user();
    const room = "asset:SOL";
    const cg = await sock(room, ghost);
    const cv = await sock(room, viewer);
    const anon = await sock(room, null);
    say(cg, "boo");
    cg.send({ t: "typing" });
    await until(() => cv.of("msg").some((m) => m.text === "boo"));
    await until(() => anon.of("msg").some((m) => m.text === "boo"));
    cv.send({ t: "read", upto: 1 });
    await new Promise((r) => setTimeout(r, 40));

    const seen = [...cv.msgs, ...anon.msgs, ...cg.msgs.filter((m) => m.t !== "hello")];
    expect(JSON.stringify(seen)).not.toContain(ghost.wallet);
    const msg = cv.of("msg").find((m) => m.text === "boo");
    expect(msg.from).toMatch(/^~/);
    expect(msg.author).toMatchObject({ handle, href: expect.any(String) });
    // The author sees their own message under the same alias everyone else sees.
    expect(cg.of("msg").find((m) => m.text === "boo").from).toBe(msg.from);

    const hist = await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/history`);
    expect(await text(hist)).not.toContain(ghost.wallet);
  });

  it("the alias differs per room, so two rooms can't be joined up", async () => {
    const ghost = await user();
    await hideWallet(ghost.wallet);
    const a = await sock("asset:SOL", ghost);
    const b = await sock("asset:BTC", ghost);
    say(a, "one");
    say(b, "two");
    await until(() => a.of("msg").length === 1 && b.of("msg").length === 1);
    expect(a.of("msg")[0].from).not.toBe(b.of("msg")[0].from);
  });

  it("a public wallet still shows as itself", async () => {
    const u = await user();
    const other = await user();
    const c = await sock("asset:BTC", u);
    const o = await sock("asset:BTC", other);
    say(c, "hello");
    await until(() => o.of("msg").length === 1);
    expect(o.of("msg")[0].from).toBe(u.wallet);
  });

  it("DM: opaque room id, summaries and the request inbox name the hidden side by card", async () => {
    const ghost = await user();
    const handle = await hideWallet(ghost.wallet);
    const other = await user();
    await everyone(other.wallet);

    // Ghost asks to message `other`; other's inbox and room list must not show the wallet.
    const open = await post(ghost, "/dm", { who: other.wallet });
    const { room } = (await open.json()) as { room: string };
    expect(room).toMatch(/^dm:[a-f0-9]{24}$/);
    expect(room).not.toContain(ghost.wallet);
    const c = await sock(room, other);
    expect(JSON.stringify(c.msgs)).not.toContain(ghost.wallet);
    const list = await text(await api("/api/v1/chat/rooms", { cookie: other.cookie }));
    expect(list).not.toContain(ghost.wallet);
    expect(list).toContain(handle);
    // And the ghost still sees the other player's (public) wallet.
    expect(await text(await api("/api/v1/chat/rooms", { cookie: ghost.cookie }))).toContain(
      other.wallet,
    );
  });

  it("DM request inbox: a hidden sender is a card without a wallet", async () => {
    const ghost = await user();
    const handle = await hideWallet(ghost.wallet);
    const other = await user();
    const res = await post(ghost, "/dm/request", { who: other.wallet, text: "hi there" });
    expect(res.status).toBe(200);
    const inbox = await text(await api("/api/v1/chat/requests", { cookie: other.cookie }));
    expect(inbox).not.toContain(ghost.wallet);
    expect(inbox).toContain(handle);
    const { room } = JSON.parse(inbox).requests[0] as { room: string };
    // The request room's history for the recipient carries no wallet either.
    const hist = await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/history`, {
      cookie: other.cookie,
    });
    expect(await text(hist)).not.toContain(ghost.wallet);
  });

  it("DM by handle works for a hidden player, and an unknown handle looks like any refusal", async () => {
    const ghost = await user();
    const handle = await hideWallet(ghost.wallet);
    await everyone(ghost.wallet);
    const other = await user();
    const ok = await post(other, "/dm", { who: handle });
    expect(ok.status).toBe(200);
    expect(await text(ok)).not.toContain(ghost.wallet);
    expect((await post(other, "/dm", { who: "nobody_here_x" })).status).toBe(404);
  });

  it("group: members, system lines, invite answers and the group card never show the wallet", async () => {
    const ghost = await user();
    const handle = await hideWallet(ghost.wallet);
    const friend = await user();
    const created = await post(ghost, "/groups", { name: "Quiet room" });
    const body = await created.text();
    expect(body).not.toContain(ghost.wallet);
    const { group, room } = JSON.parse(body) as { group: { id: string }; room: string };

    const inv = await post(ghost, `/groups/${group.id}/invite`, { who: friend.wallet });
    expect(inv.status).toBe(200);
    expect(await text(inv)).not.toContain(friend.wallet);
    // The invitee sees who it is from as a card.
    const card = await text(
      await api(`/api/v1/chat/groups/${group.id}`, { cookie: friend.cookie }),
    );
    expect(card).not.toContain(ghost.wallet);
    expect((await post(friend, `/groups/${group.id}/accept`)).status).toBe(200);

    const full = await text(
      await api(`/api/v1/chat/groups/${group.id}`, { cookie: friend.cookie }),
    );
    expect(full).not.toContain(ghost.wallet);
    expect(full).toContain(handle);

    const hist = await text(
      await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/history`, {
        cookie: friend.cookie,
      }),
    );
    expect(hist).not.toContain(ghost.wallet);

    const cf = await sock(room, friend);
    const cg = await sock(room, ghost);
    say(cg, "from the shadows");
    await until(() => cf.of("msg").some((m) => m.text === "from the shadows"));
    expect(JSON.stringify(cf.msgs)).not.toContain(ghost.wallet);
    const mine = await text(await api("/api/v1/chat/rooms", { cookie: friend.cookie }));
    expect(mine).not.toContain(ghost.wallet);
  });

  it("blocking a hidden author works by message, with no alias-to-wallet lookup", async () => {
    const ghost = await user();
    await hideWallet(ghost.wallet);
    const reader = await user();
    const { room } = (await (await post(ghost, "/groups", { name: "blocks" })).json()) as {
      group: { id: string };
      room: string;
    };
    const id = room.slice("group:".length);
    expect((await post(ghost, `/groups/${id}/invite`, { who: reader.wallet })).status).toBe(200);
    expect((await post(reader, `/groups/${id}/accept`)).status).toBe(200);
    const cg = await sock(room, ghost);
    const cr = await sock(room, reader);
    say(cg, "first");
    await until(() => cr.of("msg").some((m) => m.text === "first"));
    const seq = cr.of("msg").find((m) => m.text === "first").seq;
    const res = await post(reader, `/rooms/${encodeURIComponent(room)}/messages/${seq}/block`);
    expect(res.status).toBe(200);
    expect(await text(res)).not.toContain(ghost.wallet);
    // Later messages no longer reach the blocker, live or from history.
    say(cg, "second");
    await new Promise((r) => setTimeout(r, 80));
    expect(cr.of("msg").some((m) => m.text === "second")).toBe(false);
    const hist = (await (
      await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/history`, { cookie: reader.cookie })
    ).json()) as { messages: { text: string }[] };
    expect(hist.messages.some((m) => m.text === "second")).toBe(false);
  });
});
