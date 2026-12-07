// A player who hides their wallet (profile wallet_visibility "hidden") must not be nameable by
// wallet in anything chat sends: frames, history, summaries, requests, groups, system lines,
// room ids and invite answers. One test per surface, each looking for the raw wallet string.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { EXPORT_PAGE } from "../src/safety/export";
import { encodeCursor } from "../src/safety/reports";
import { clearGraphCache } from "../src/social/graph";
import { api, randomAddress } from "./helpers";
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

  it("blocking a hidden author preserves privacy and can be undone only by the blocker", async () => {
    const ghost = await user();
    const handle = await hideWallet(ghost.wallet);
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
    const { ref } = await res.json<{ ref: string }>();
    expect(ref).toMatch(/^b_[a-f0-9]{32}$/);
    const direct = (method: "POST" | "DELETE") =>
      api(`/api/v1/blocks/${ghost.wallet}`, { method, cookie: reader.cookie });
    // A hidden wallet and an address nobody has used give the same answer, and write nothing.
    const stranger = randomAddress();
    const probe = (method: "POST" | "DELETE", wallet: string) =>
      api(`/api/v1/blocks/${wallet}`, { method, cookie: reader.cookie });
    for (const method of ["POST", "DELETE"] as const) {
      const hiddenRes = await probe(method, ghost.wallet);
      const unknownRes = await probe(method, stranger);
      expect(hiddenRes.status).toBe(404);
      expect(unknownRes.status).toBe(404);
      const shape = async (res: Response) => {
        const { error } = (await res.json()) as { error: { code: string; message: string } };
        return { code: error.code, message: error.message };
      };
      expect(await shape(hiddenRes)).toEqual(await shape(unknownRes));
    }
    expect(
      await env.DB.prepare("SELECT 1 FROM blocks WHERE blocker = ? AND blocked = ?")
        .bind(reader.wallet, stranger)
        .first(),
    ).toBeNull();
    expect((await direct("POST")).status).toBe(404);
    // The block made from chat is still there: only its reference removes it.
    expect((await direct("DELETE")).status).toBe(404);
    const listed = await api("/api/v1/blocks", { cookie: reader.cookie });
    const list = await text(listed);
    expect(list).not.toContain(ghost.wallet);
    expect(list).not.toContain(handle);
    expect(JSON.parse(list).blocks).toEqual([{ wallet: null, ref, createdAt: expect.any(Number) }]);
    const del = (u: User) => api(`/api/v1/blocks/${ref}`, { method: "DELETE", cookie: u.cookie });
    // A different wallet presenting the ref sees the same idempotent response but can't remove it.
    expect(await (await del(ghost)).json()).toEqual({ wallet: null, blocked: false });
    // Later messages no longer reach the blocker, live or from history.
    say(cg, "second");
    await new Promise((r) => setTimeout(r, 80));
    expect(cr.of("msg").some((m) => m.text === "second")).toBe(false);
    const hist = (await (
      await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/history`, { cookie: reader.cookie })
    ).json()) as { messages: { text: string }[] };
    expect(hist.messages.some((m) => m.text === "second")).toBe(false);

    expect(await (await del(reader)).json()).toEqual({ wallet: null, blocked: false });
    expect(await (await del(reader)).json()).toEqual({ wallet: null, blocked: false });
    const restored = await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/history`, {
      cookie: reader.cookie,
    });
    const restoredText = await text(restored);
    expect(restoredText).toContain("first");
    expect(restoredText).not.toContain(ghost.wallet);
  });

  it("self-export pages use opaque cursors and never export a hidden wallet address", async () => {
    const reader = await user();
    const ghost = await user();
    const handle = await hideWallet(ghost.wallet);
    const wallets = Array.from({ length: EXPORT_PAGE + 1 }, () => randomAddress());
    wallets[EXPORT_PAGE - 1] = ghost.wallet;
    const refs = wallets.map((_, i) => `b_${i.toString(16).padStart(32, "0")}`);
    for (let i = 0; i < wallets.length; i += 50) {
      await env.DB.batch(
        wallets
          .slice(i, i + 50)
          .map((wallet, j) =>
            env.DB.prepare(
              "INSERT INTO blocks (blocker, blocked, created_at, block_ref) VALUES (?, ?, ?, ?)",
            ).bind(reader.wallet, wallet, 1, refs[i + j]),
          ),
      );
    }
    const page = (cursor: string) =>
      api(`/api/v1/me/data-export?cursor=${encodeURIComponent(cursor)}`, { cookie: reader.cookie });
    const read = await page(encodeCursor({ source: "blocks", cursor: null }));
    expect(read.status).toBe(200);
    const body = await text(read);
    expect(body).not.toContain(ghost.wallet);
    expect(body).not.toContain(handle);
    const first = JSON.parse(body);
    expect(first.rows).toHaveLength(EXPORT_PAGE);
    expect(first.rows.at(-1)).toEqual({ wallet: null, ref: refs[EXPORT_PAGE - 1], createdAt: 1 });
    expect(first.next).toBe(encodeCursor({ source: "blocks", cursor: refs[EXPORT_PAGE - 1] }));
    const second = await page(first.next);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      source: "blocks",
      rows: [{ wallet: wallets.at(-1), ref: refs.at(-1), createdAt: 1 }],
    });
    expect((await page(encodeCursor({ source: "blocks", cursor: ghost.wallet }))).status).toBe(400);
  });
});

describe("no wallet-to-handle lookup (round-2 blocker)", () => {
  async function privateProfile(wallet: string) {
    const h = `priv_${Math.random().toString(36).slice(2, 8)}`;
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      `INSERT INTO profiles (wallet, handle, handle_key, display_name, wallet_visibility,
         profile_visibility, created_at, updated_at) VALUES (?1, ?2, ?2, 'P', 'public', 'private', ?3, ?3)`,
    )
      .bind(wallet, h, now)
      .run();
    return h;
  }

  it("DM by a hidden wallet is refused like an unknown handle, and makes no room", async () => {
    const ghost = await user();
    const handle = await hideWallet(ghost.wallet);
    await everyone(ghost.wallet);
    const scanner = await user();
    // By handle it works; by the wallet it is the same answer as an unknown handle.
    const byHandle = await post(scanner, "/dm", { who: handle });
    expect(byHandle.status).toBe(200);
    const unknown = await post(scanner, "/dm", { who: "no_such_handle_zz" });
    const byWallet = await post(scanner, "/dm", { who: ghost.wallet });
    expect(byWallet.status).toBe(unknown.status);
    const same = async (r: Response) => (await text(r)).replace(/"requestId":"[^"]*"/, "");
    expect(await same(byWallet)).toBe(await same(unknown));
    // The request path too, and nothing was written for it.
    const req = await post(scanner, "/dm/request", { who: ghost.wallet, text: "who are you" });
    expect(req.status).toBe(404);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_requests WHERE sender = ?")
      .bind(scanner.wallet)
      .first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it("the same-room-id oracle is gone: the wallet never returns the room the handle does", async () => {
    const ghost = await user();
    const handle = await hideWallet(ghost.wallet);
    await everyone(ghost.wallet);
    const scanner = await user();
    const a = (await (await post(scanner, "/dm", { who: handle })).json()) as { room: string };
    expect(a.room).toMatch(/^dm:/);
    const b = await post(scanner, "/dm", { who: ghost.wallet });
    expect(b.status).toBe(404);
    expect(await text(b)).not.toContain(a.room);
  });

  it("a scanner can't invite a hidden or private wallet to learn the handle", async () => {
    const ghost = await user();
    const handle = await hideWallet(ghost.wallet);
    const priv = await user();
    const privHandle = await privateProfile(priv.wallet);
    const admin = await user();
    const { group } = (await (await post(admin, "/groups", { name: "scan" })).json()) as {
      group: { id: string };
    };
    for (const w of [ghost.wallet, priv.wallet]) {
      const res = await post(admin, `/groups/${group.id}/invite`, { who: w });
      expect(res.status).toBe(404);
    }
    // Nothing is invited, so no row can carry a handle.
    const card = await text(await api(`/api/v1/chat/groups/${group.id}`, { cookie: admin.cookie }));
    expect(card).not.toContain(handle);
    expect(card).not.toContain(privHandle);
    // By handle the hidden-wallet player can be invited, and the rows then show no wallet.
    expect((await post(admin, `/groups/${group.id}/invite`, { who: handle })).status).toBe(200);
    const after = await text(
      await api(`/api/v1/chat/groups/${group.id}`, { cookie: admin.cookie }),
    );
    expect(after).not.toContain(ghost.wallet);
  });

  it("a private profile's wallet is refused for a DM the same way", async () => {
    const priv = await user();
    await privateProfile(priv.wallet);
    await everyone(priv.wallet);
    const scanner = await user();
    expect((await post(scanner, "/dm", { who: priv.wallet })).status).toBe(404);
  });
});
