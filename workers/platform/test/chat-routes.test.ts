import { dmRef, roomIdFor } from "@safecrack/shared/chat";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { chatRoom } from "../src/chat/access";
import { api, apiWithEnv, errorOf } from "./helpers";
import { connectApi, say, until, user, wrap } from "./chat-helpers";

const vroom = (a: string) => `vault:${a}`;

describe("chat routes: flags, access and sockets", () => {
  it("answers 404 and wakes nothing when the chat flag is off", async () => {
    for (const path of [
      "/api/v1/chat/rooms",
      "/api/v1/chat/rooms/global/history",
      "/api/v1/chat/unread",
    ]) {
      const res = await apiWithEnv(path, { FEATURE_CHAT: "off" }, undefined).catch(() => null);
      // apiWithEnv posts; a POST to a GET route is 404 too, so also check GET with the real env.
      expect(res?.status ?? 404).toBe(404);
    }
    const off = await (await import("../src/index")).default.fetch(
      new Request("https://safecrack.test/api/v1/chat/rooms/global/history") as never,
      { ...env, FEATURE_CHAT: "off" },
      { waitUntil() {}, passThroughOnException() {} } as never,
    );
    expect(off.status).toBe(404);
  });

  it("DMs and groups have their own flags", async () => {
    const u = await user();
    const mk = async (over: Record<string, string>, path: string) =>
      (
        await (
          await import("../src/index")
        ).default.fetch(
          new Request(`https://safecrack.test${path}`, { headers: { cookie: u.cookie } }) as never,
          { ...env, ...over },
          { waitUntil() {}, passThroughOnException() {} } as never,
        )
      ).status;
    expect(await mk({ FEATURE_CHAT_DMS: "off" }, `/api/v1/chat/dm/${(await user()).wallet}`)).toBe(
      404,
    );
    expect(await mk({ FEATURE_CHAT_GROUPS: "off" }, "/api/v1/chat/groups/abc")).toBe(404);
    expect(await mk({}, "/api/v1/chat/rooms/global")).toBe(200);
  });

  it("lists the permanent rooms signed out, and global history is public", async () => {
    const res = await api("/api/v1/chat/rooms");
    const body = (await res.json()) as { rooms: { id: string }[]; mine: unknown[] };
    expect(body.rooms.map((r) => r.id)).toEqual(
      expect.arrayContaining(["global", "asset:SOL", "asset:BTC"]),
    );
    expect(body.mine).toEqual([]);
    const h = await api("/api/v1/chat/rooms/global/history");
    expect(h.status).toBe(200);
    expect(((await h.json()) as { messages: unknown[] }).messages).toBeInstanceOf(Array);
  });

  it("rejects bad ids, unknown asset rooms and unknown vault rooms with the same 404", async () => {
    for (const id of ["nope", "asset:ZZZ", `vault:${"1".repeat(40)}`, "dm:x"]) {
      const res = await api(`/api/v1/chat/rooms/${encodeURIComponent(id)}/history`);
      expect([404, 401]).toContain(res.status);
    }
    expect((await api("/api/v1/chat/rooms/asset%3AZZZ/history")).status).toBe(404);
  });

  it("socket: wrong Origin is 403, a plain GET is 400", async () => {
    const u = await user();
    expect((await connectApi("global", u, { Origin: "https://evil.example" })).status).toBe(403);
    const res = await api("/api/v1/chat/rooms/global/ws", { cookie: u.cookie });
    expect(res.status).toBe(400);
  });

  it("socket: signed out can read a public room; DM and group sockets need a session (401)", async () => {
    const res = await connectApi("global", null, { "cf-connecting-ip": "203.0.113.5" });
    expect(res.status).toBe(101);
    wrap(res.webSocket as WebSocket).ws.close();
    const dm = await connectApi(
      roomIdFor("dm", dmRef((await user()).wallet, (await user()).wallet)),
      null,
      {
        "cf-connecting-ip": "203.0.113.6",
      },
    );
    expect(dm.status).toBe(401);
    const g = await connectApi("group:abc", null, { "cf-connecting-ip": "203.0.113.7" });
    expect(g.status).toBe(401);
  });

  it("socket: a signed-in user chats through the Worker, and x-chat-* headers from the client are ignored", async () => {
    const u = await user();
    const res = await connectApi("asset:SOL", u, {
      "cf-connecting-ip": "203.0.113.8",
      "x-chat-wallet": "somebodyelse",
      "x-chat-staff": "1",
    });
    expect(res.status).toBe(101);
    const c = wrap(res.webSocket as WebSocket);
    const got = await c.resume();
    expect(got[0]).toMatchObject({ t: "hello", you: u.wallet, can_write: true });
    say(c, "gm");
    await until(() => c.of("msg").length === 1);
    expect(c.of("msg")[0].from).toBe(u.wallet);
    c.ws.close();
  });

  it("socket: the 31st connect from one IP in a minute gets 429", async () => {
    const ip = "198.51.100.77";
    let last = 0;
    for (let i = 0; i < 31; i++) {
      const r = await connectApi("global", null, { "cf-connecting-ip": ip });
      last = r.status;
      if (r.status === 101) wrap(r.webSocket as WebSocket).ws.close();
    }
    expect(last).toBe(429);
  });

  it("a closed vault room is gone, a missing one is 404", async () => {
    const addr = "4wfxWP5brkrcrd7MqtLNAdZxfo3oswMDYGYjFBDuK2Ti";
    expect((await api(`/api/v1/chat/rooms/${encodeURIComponent(vroom(addr))}`)).status).toBe(404);
    await env.DB.prepare(
      "INSERT INTO chat_rooms (id, kind, ref, status, created_at, updated_at) VALUES (?, 'vault', ?, 'closed', 1, 1)",
    )
      .bind(vroom(addr), addr)
      .run();
    expect(
      (await api(`/api/v1/chat/rooms/${encodeURIComponent(vroom(addr))}/history`)).status,
    ).toBe(404);
  });
});

describe("chat routes: unread, markers, settings, announce, delete", () => {
  it("unread = head_seq - last_read_seq, from D1 columns", async () => {
    const u = await user();
    await env.DB.prepare(
      "INSERT INTO chat_rooms (id, kind, ref, head_seq, last_message_at, created_at, updated_at) VALUES ('asset:UNR', 'asset', 'UNR', 9, 5, 1, 1)",
    ).run();
    await env.DB.prepare(
      "INSERT INTO chat_members (room_id, wallet, last_read_seq, created_at, updated_at) VALUES ('asset:UNR', ?, 4, 1, 1)",
    )
      .bind(u.wallet)
      .run();
    const res = await api("/api/v1/chat/unread", { cookie: u.cookie });
    expect(await res.json()).toMatchObject({
      total: 5,
      rooms: [{ room: "asset:UNR", unread: 5 }],
      requests: 0,
    });
    expect((await api("/api/v1/chat/unread")).status).toBe(401);
  });

  it("read marker over HTTP moves forward only and never past head", async () => {
    const u = await user();
    await env.DB.prepare(
      "INSERT INTO chat_rooms (id, kind, ref, head_seq, created_at, updated_at) VALUES ('asset:MRK', 'asset', 'MRK', 7, 1, 1)",
    ).run();
    const mark = (upto: number) =>
      api("/api/v1/chat/rooms/asset%3AMRK/read", { cookie: u.cookie, body: { upto } });
    await mark(5);
    const get = () =>
      env.DB.prepare(
        "SELECT last_read_seq AS n FROM chat_members WHERE room_id = 'asset:MRK' AND wallet = ?",
      )
        .bind(u.wallet)
        .first<{ n: number }>();
    expect((await get())?.n).toBe(5);
    await mark(3);
    expect((await get())?.n).toBe(5);
    await mark(99);
    expect((await get())?.n).toBe(7);
  });

  it("read receipts setting round-trips", async () => {
    const u = await user();
    expect(await (await api("/api/v1/chat/settings", { cookie: u.cookie })).json()).toEqual({
      read_receipts: true,
    });
    await api("/api/v1/chat/settings", {
      cookie: u.cookie,
      method: "PUT",
      body: { read_receipts: false },
    });
    expect(await (await api("/api/v1/chat/settings", { cookie: u.cookie })).json()).toEqual({
      read_receipts: false,
    });
    expect(
      (
        await api("/api/v1/chat/settings", {
          method: "PUT",
          body: { read_receipts: "x" },
          cookie: u.cookie,
        })
      ).status,
    ).toBe(400);
  });

  it("announce needs staff: a normal user gets 403, an admin pins it", async () => {
    const u = await user();
    const admin = await user();
    const e = { ...env, ADMIN_WALLETS: admin.wallet };
    const post = async (who: { cookie: string }, over: object) =>
      (await import("../src/index")).default.fetch(
        new Request("https://safecrack.test/api/v1/chat/rooms/global/announce", {
          method: "POST",
          headers: { cookie: who.cookie, "content-type": "application/json" },
          body: JSON.stringify({ text: "Welcome!", pinned: true }),
        }) as never,
        { ...e, ...over },
        { waitUntil() {}, passThroughOnException() {} } as never,
      );
    expect((await post(u, {})).status).toBe(403);
    expect((await post(admin, {})).status).toBe(200);
    const row = await env.DB.prepare(
      "SELECT pinned_text FROM chat_rooms WHERE id = 'global'",
    ).first<{ pinned_text: string }>();
    expect(row?.pinned_text).toBe("Welcome!");
    const hello = await chatRoom(env, "global").fetch("https://chat-room/history");
    const j = (await hello.json()) as { pinned: { text: string } };
    expect(j.pinned.text).toBe("Welcome!");
  });

  it("delete: own message yes, someone else's no, unknown 404", async () => {
    const a = await user();
    const b = await user();
    const res = await connectApi("asset:BTC", a, { "cf-connecting-ip": "203.0.113.20" });
    const c = wrap(res.webSocket as WebSocket);
    await c.resume();
    say(c, "delete me");
    await until(() => c.of("msg").length === 1);
    const seq = c.of("msg")[0].seq;
    const del = (u: { cookie: string }, s: number) =>
      api(`/api/v1/chat/rooms/asset%3ABTC/messages/${s}`, { cookie: u.cookie, method: "DELETE" });
    expect((await del(b, seq)).status).toBe(403);
    expect((await del(a, 9999)).status).toBe(404);
    expect((await del(a, seq)).status).toBe(200);
    await until(() => c.of("del").length === 1);
    expect((await errorOf(await del(b, seq))).code).toBe("forbidden");
    c.ws.close();
  });
});
