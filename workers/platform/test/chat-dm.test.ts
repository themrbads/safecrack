import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { chatRoom } from "../src/chat/access";
import { dmRoomFor } from "../src/chat/dm-pairs";
import { messageAdapter, onBlock } from "../src/chat/policies";
import { ensureRoom } from "../src/chat/rooms";
import { notifier, safety } from "../src/chat/deps";
import { clearGraphCache } from "../src/social/graph";
import { api } from "./helpers";
import { connectApi, say, until, user, wrap, type User } from "./chat-helpers";

async function setDm(w: string, dm: string) {
  await env.DB.prepare(
    "INSERT INTO privacy_settings (wallet, dm, updated_at) VALUES (?, ?, 1) ON CONFLICT (wallet) DO UPDATE SET dm = ?2",
  )
    .bind(w, dm)
    .run();
  clearGraphCache();
}
async function follow(a: string, b: string) {
  await env.DB.prepare(
    "INSERT INTO follows (follower, followee, status, notify_bell, created_at) VALUES (?, ?, 'active', 0, 1)",
  )
    .bind(a, b)
    .run();
  clearGraphCache();
}
const open = (me: User, who: string) =>
  api("/api/v1/chat/dm", { cookie: me.cookie, body: { who } });
const request = (me: User, who: string, text: string) =>
  api("/api/v1/chat/dm/request", { cookie: me.cookie, body: { who, text } });
let ip = 100;
const sock = async (room: string, u: User) => {
  const res = await connectApi(room, u, { "cf-connecting-ip": `203.0.114.${++ip % 250}` });
  expect(res.status).toBe(101);
  const c = wrap(res.webSocket as WebSocket);
  await c.resume();
  return c;
};

describe("DM matrix", () => {
  it("everyone: opens straight away and both can chat live", async () => {
    const a = await user();
    const b = await user();
    await setDm(b.wallet, "everyone");
    const res = await open(a, b.wallet);
    const body = (await res.json()) as { room: string; state: string };
    expect(body).toEqual({ room: await dmRoomFor(env, a.wallet, b.wallet), state: "open" });
    expect(body.room).toMatch(/^dm:[a-f0-9]{24}$/);
    const ca = await sock(body.room, a);
    const cb = await sock(body.room, b);
    say(ca, "hey");
    await until(() => cb.of("msg").length === 1);
    say(cb, "hi back");
    await until(() => ca.of("msg").length === 2);
    expect(ca.of("msg").map((m) => m.text)).toEqual(["hey", "hi back"]);
  });

  it("followers: a follower opens it, a stranger gets the generic 404", async () => {
    const a = await user();
    const stranger = await user();
    const b = await user();
    await setDm(b.wallet, "followers");
    await follow(a.wallet, b.wallet);
    expect(((await (await open(a, b.wallet)).json()) as { state: string }).state).toBe("open");
    expect((await open(stranger, b.wallet)).status).toBe(404);
  });

  it("nobody: refused for everyone, even followers", async () => {
    const a = await user();
    const b = await user();
    await setDm(b.wallet, "nobody");
    await follow(a.wallet, b.wallet);
    expect((await open(a, b.wallet)).status).toBe(404);
  });

  it("self, bad wallet and a blocked pair look the same: 404", async () => {
    const a = await user();
    const b = await user();
    expect((await open(a, a.wallet)).status).toBe(404);
    expect((await open(a, "not-a-wallet")).status).toBe(404);
    const spy = vi.spyOn(safety, "canInteract").mockResolvedValue({ ok: false, reason: "blocked" });
    expect((await open(a, b.wallet)).status).toBe(404);
    spy.mockRestore();
  });

  it("requests (default): stranger sends one 300-char message; recipient sees it, accepts, then both chat", async () => {
    const a = await user();
    const b = await user();
    expect(((await (await open(a, b.wallet)).json()) as { state: string }).state).toBe(
      "request_new",
    );
    const notify = vi.spyOn(notifier, "notify");
    expect((await request(a, b.wallet, "x".repeat(301))).status).toBe(400);
    const res = await request(a, b.wallet, "hi, want to talk strategy?");
    expect(res.status).toBe(200);
    const { room, state } = (await res.json()) as { room: string; state: string };
    expect(state).toBe("request_sent");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]?.[1]).toMatchObject({ kind: "dm_request", to: b.wallet });
    expect(JSON.stringify(notify.mock.calls[0]?.[1])).not.toContain("strategy");
    notify.mockRestore();

    // The recipient sees it in the inbox and can read, but not write.
    const inbox = (await (await api("/api/v1/chat/requests", { cookie: b.cookie })).json()) as {
      requests: { from: { wallet: string | null }; room: string }[];
    };
    expect(inbox.requests).toEqual([
      expect.objectContaining({ from: expect.objectContaining({ wallet: a.wallet }), room }),
    ]);
    const cb = await sock(room, b);
    expect(cb.of("hello")[0].can_write).toBe(false);
    expect(cb.of("snapshot")[0]?.messages ?? cb.of("msg")).toHaveLength(1);
    say(cb, "can i answer?");
    await until(() => cb.of("error").length === 1);
    expect(cb.of("error")[0].code).toBe("read_only");

    // The sender's second message waits for acceptance.
    const ca = await sock(room, a);
    say(ca, "hello??");
    await until(() => ca.of("error").length === 1);
    expect(ca.of("error")[0].code).toBe("request_pending");
    expect(((await (await open(a, b.wallet)).json()) as { state: string }).state).toBe(
      "request_sent",
    );
    expect((await request(a, b.wallet, "again")).status).toBe(409);

    // Accept: normal chat, live, no reconnect needed.
    expect(
      (
        await api(`/api/v1/chat/requests/${encodeURIComponent(room)}/accept`, {
          cookie: b.cookie,
          body: {},
        })
      ).status,
    ).toBe(200);
    await until(() => cb.of("hello").length === 2);
    expect(cb.of("hello")[1].can_write).toBe(true);
    say(cb, "sure, go");
    await until(() => ca.of("msg").some((m) => m.text === "sure, go"));
    say(ca, "great");
    await until(() => cb.of("msg").some((m) => m.text === "great"));
    const after = (await (await api("/api/v1/chat/requests", { cookie: b.cookie })).json()) as {
      requests: unknown[];
    };
    expect(after.requests).toEqual([]);
  });

  it("leaves a request retryable when the room cannot store the first message", async () => {
    const a = await user();
    const b = await user();
    const room = await dmRoomFor(env, a.wallet, b.wallet);
    const stub = chatRoom(env, room);
    await runInDurableObject(stub, async (_room, state) => {
      state.storage.sql.exec(
        "CREATE TRIGGER fail_request BEFORE INSERT ON msgs BEGIN SELECT RAISE(ABORT, 'test storage failure'); END",
      );
    });
    expect((await request(a, b.wallet, "first try")).status).toBe(500);
    expect(await (await open(a, b.wallet)).json()).toEqual({ room: "", state: "request_new" });
    expect(await (await api("/api/v1/chat/requests", { cookie: b.cookie })).json()).toEqual({
      requests: [],
    });
    expect((await connectApi(room, b)).status).toBe(404);
    await runInDurableObject(stub, async (_room, state) => {
      state.storage.sql.exec("DROP TRIGGER fail_request");
    });
    expect((await request(a, b.wallet, "first try")).status).toBe(200);
    expect(await stub.headSeqNow()).toBe(1);
    expect(await stub.getMessage(1)).toMatchObject({ text: "first try" });
  });

  it("finishes a stored request once after publication rolls back", async () => {
    const a = await user();
    const b = await user();
    const room = await dmRoomFor(env, a.wallet, b.wallet);
    const stub = chatRoom(env, room);
    const notify = vi.spyOn(notifier, "notify").mockResolvedValue();
    await env.DB.prepare(
      `CREATE TRIGGER fail_publish BEFORE UPDATE OF status ON chat_requests
       WHEN NEW.status = 'pending' BEGIN SELECT RAISE(ABORT, 'test publication failure'); END`,
    ).run();
    try {
      expect((await request(a, b.wallet, "original request")).status).toBe(500);
      expect(await stub.headSeqNow()).toBe(1);
      expect(await (await api("/api/v1/chat/requests", { cookie: b.cookie })).json()).toEqual({
        requests: [],
      });
      expect((await connectApi(room, b)).status).toBe(404);
      expect(notify).not.toHaveBeenCalled();
    } finally {
      await env.DB.prepare("DROP TRIGGER fail_publish").run();
    }
    try {
      const retries = await Promise.all([
        request(a, b.wallet, "retry one"),
        request(a, b.wallet, "retry two"),
      ]);
      expect(retries.map((res) => res.status).sort()).toEqual([200, 409]);
      expect(await stub.headSeqNow()).toBe(1);
      expect(await stub.getMessage(1)).toMatchObject({ text: "original request" });
      const attempt = await env.DB.prepare(
        "SELECT status, attempts FROM chat_requests WHERE sender = ? AND recipient = ?",
      )
        .bind(a.wallet, b.wallet)
        .first();
      expect(attempt).toMatchObject({ status: "pending", attempts: 1 });
      expect(notify).toHaveBeenCalledTimes(1);
    } finally {
      notify.mockRestore();
    }
  });

  it("retires an unpublished room when a player blocks the other", async () => {
    const a = await user();
    const b = await user();
    const before = await dmRoomFor(env, a.wallet, b.wallet);
    const stub = chatRoom(env, before);
    await ensureRoom(env, { kind: "dm", ref: before.slice(3) });
    await env.DB.prepare(
      `INSERT INTO chat_requests (sender, recipient, room_id, status, attempts, created_at, updated_at)
       VALUES (?1, ?2, ?3, 'preparing', 1, ?4, ?4)`,
    )
      .bind(a.wallet, b.wallet, before, Math.floor(Date.now() / 1000))
      .run();
    expect(await stub.requestMessage(a.wallet, b.wallet, "private draft", 1)).toBe(true);
    await onBlock(env, b.wallet, a.wallet);
    expect(await stub.requestMessage(a.wallet, b.wallet, "retry", 1)).toBe(false);
    const after = await dmRoomFor(env, a.wallet, b.wallet);
    expect(after).not.toBe(before);
    expect(await chatRoom(env, after).headSeqNow()).toBe(0);
  });

  it("an unpublished request lapses after an hour: the pair moves rooms and gets the attempt back", async () => {
    const a = await user();
    const b = await user();
    const before = await dmRoomFor(env, a.wallet, b.wallet);
    await ensureRoom(env, { kind: "dm", ref: before.slice(3) });
    const stub = chatRoom(env, before);
    const now = Math.floor(Date.now() / 1000);
    const reserve = (at: number) =>
      env.DB.prepare(
        `INSERT INTO chat_requests (sender, recipient, room_id, status, attempts, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'preparing', 2, ?4, ?4)
         ON CONFLICT (sender, recipient) DO UPDATE SET status = 'preparing', updated_at = ?4`,
      )
        .bind(a.wallet, b.wallet, before, at)
        .run();
    // Fresh: the pair keeps its room, and the text can be stored.
    await reserve(now);
    expect(await dmRoomFor(env, a.wallet, b.wallet)).toBe(before);
    expect(await stub.requestMessage(a.wallet, b.wallet, "never published", 2)).toBe(true);
    // An hour and a second on, the reservation is dead: nothing more is stored for it.
    await reserve(now - 3601);
    expect(await stub.requestMessage(a.wallet, b.wallet, "late", 2)).toBe(false);
    const after = await dmRoomFor(env, a.wallet, b.wallet);
    expect(after).not.toBe(before);
    expect(await dmRoomFor(env, b.wallet, a.wallet)).toBe(after);
    expect(
      await env.DB.prepare(
        "SELECT status, attempts FROM chat_requests WHERE sender = ? AND recipient = ?",
      )
        .bind(a.wallet, b.wallet)
        .first(),
    ).toEqual({ status: "declined", attempts: 1 });
    expect(
      await env.DB.prepare("SELECT status FROM chat_rooms WHERE id = ?").bind(before).first(),
    ).toEqual({ status: "closed" });
  });

  it("the retention tick drops the text of an abandoned request", async () => {
    const a = await user();
    const b = await user();
    const room = await dmRoomFor(env, a.wallet, b.wallet);
    await ensureRoom(env, { kind: "dm", ref: room.slice(3) });
    const stub = chatRoom(env, room);
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      `INSERT INTO chat_requests (sender, recipient, room_id, status, attempts, created_at, updated_at)
       VALUES (?1, ?2, ?3, 'preparing', 1, ?4, ?4)`,
    )
      .bind(a.wallet, b.wallet, room, now)
      .run();
    expect(await stub.requestMessage(a.wallet, b.wallet, "abandoned text", 1)).toBe(true);
    expect(await stub.headSeqNow()).toBe(1);
    // The reservation lapsed an hour ago and the room's wake-up is due.
    await env.DB.batch([
      env.DB.prepare("UPDATE chat_requests SET updated_at = ? WHERE room_id = ?").bind(
        now - 3601,
        room,
      ),
      env.DB.prepare("UPDATE chat_rooms SET prune_at = 1 WHERE id = ?").bind(room),
    ]);
    await messageAdapter.prune(
      env,
      { removed: now - 30 * 86_400, held: now - 14 * 86_400, deleted: now - 30 * 86_400 },
      50,
    );
    expect(await stub.headSeqNow()).toBe(0);
    expect(
      await env.DB.prepare(
        "SELECT status, attempts FROM chat_requests WHERE sender = ? AND recipient = ?",
      )
        .bind(a.wallet, b.wallet)
        .first(),
    ).toEqual({ status: "declined", attempts: 0 });
    expect(await dmRoomFor(env, a.wallet, b.wallet)).not.toBe(room);
  });

  it("decline is silent: the sender still sees 'sent', the recipient loses access", async () => {
    const a = await user();
    const b = await user();
    const { room } = (await (await request(a, b.wallet, "hello")).json()) as { room: string };
    const dec = await api(`/api/v1/chat/requests/${encodeURIComponent(room)}/decline`, {
      cookie: b.cookie,
      body: {},
    });
    expect(dec.status).toBe(200);
    expect(((await (await open(a, b.wallet)).json()) as { state: string }).state).toBe(
      "request_sent",
    );
    expect(
      (await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/history`, { cookie: b.cookie }))
        .status,
    ).toBe(404);
    // Only the recipient can answer.
    expect(
      (
        await api(`/api/v1/chat/requests/${encodeURIComponent(room)}/accept`, {
          cookie: a.cookie,
          body: {},
        })
      ).status,
    ).toBe(404);
  });

  it("limits: 3 requests to one person ever, 10 new requests a day", async () => {
    const a = await user();
    const b = await user();
    for (let i = 0; i < 3; i++) {
      const { room } = (await (await request(a, b.wallet, `try ${i}`)).json()) as { room: string };
      await api(`/api/v1/chat/requests/${encodeURIComponent(room)}/decline`, {
        cookie: b.cookie,
        body: {},
      });
      // A silent decline keeps the pair "sent" for the sender, so reset it the way a re-request would arrive.
      await env.DB.prepare(
        "UPDATE chat_members SET status = 'declined' WHERE room_id = ? AND wallet = ?",
      )
        .bind(room, b.wallet)
        .run();
      await env.DB.prepare(
        "UPDATE chat_members SET status = 'removed' WHERE room_id = ? AND wallet = ?",
      )
        .bind(room, a.wallet)
        .run();
    }
    const fourth = await request(a, b.wallet, "once more");
    expect(fourth.status).toBe(429);

    const c = await user();
    const targets = await Promise.all(Array.from({ length: 10 }, () => user()));
    for (const t of targets) expect((await request(c, t.wallet, "hi")).status).toBe(200);
    expect((await request(c, (await user()).wallet, "hi")).status).toBe(429);
  });

  it("blocking removes the room for both and closes their sockets", async () => {
    const a = await user();
    const b = await user();
    await setDm(b.wallet, "everyone");
    const { room } = (await (await open(a, b.wallet)).json()) as { room: string };
    const ca = await sock(room, a);
    await onBlock(env, b.wallet, a.wallet);
    await until(() => ca.closed() !== null);
    expect(ca.closed()).toBe(4003);
    for (const u of [a, b])
      expect(
        (await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/history`, { cookie: u.cookie }))
          .status,
      ).toBe(404);
    await onBlock(env, b.wallet, a.wallet); // idempotent
  });

  it("a normal DM notifies only an absent recipient, once per 5 minutes, without the text", async () => {
    const a = await user();
    const b = await user();
    await setDm(b.wallet, "everyone");
    const { room } = (await (await open(a, b.wallet)).json()) as { room: string };
    const notify = vi.spyOn(notifier, "notify").mockResolvedValue();
    const ca = await sock(room, a);
    say(ca, "secret plans");
    say(ca, "more secret plans");
    await until(() => ca.of("msg").length === 2);
    await new Promise((r) => setTimeout(r, 30));
    const calls = notify.mock.calls.map((c) => c[1]);
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(new Set(calls.map((c) => c.dedupeKey)).size).toBe(1);
    expect(calls[0]).toMatchObject({ kind: "dm", to: b.wallet });
    expect(JSON.stringify(calls)).not.toContain("secret");
    notify.mockClear();
    const cb = await sock(room, b); // recipient is here now: no notification
    say(ca, "while you watch");
    await until(() => cb.of("msg").some((m) => m.text === "while you watch"));
    await new Promise((r) => setTimeout(r, 30));
    expect(notify).not.toHaveBeenCalled();
    notify.mockRestore();
  });

  it("a block mid-conversation is noticed within 20 messages", async () => {
    const a = await user();
    const b = await user();
    await setDm(b.wallet, "everyone");
    const { room } = (await (await open(a, b.wallet)).json()) as { room: string };
    const ca = await sock(room, a);
    // Nineteen messages in: no check yet. The 20th since the last check asks moderation again.
    await chatRoom(env, room).system("seed"); // seq 1
    for (let n = 2; n <= 19; n++) await chatRoom(env, room).system(`seed ${n}`);
    const spy = vi.spyOn(safety, "canInteract").mockResolvedValue({ ok: false, reason: "blocked" });
    say(ca, "still fine");
    await until(() => ca.of("msg").some((m) => m.text === "still fine"));
    expect(spy).not.toHaveBeenCalled();
    await chatRoom(env, room).system("seed 21");
    say(ca, "this one is checked");
    await until(() => ca.closed() !== null, 5000);
    expect(ca.closed()).toBe(4003);
    expect(ca.of("msg").some((m) => m.text === "this one is checked")).toBe(false);
    spy.mockRestore();
  });
});
