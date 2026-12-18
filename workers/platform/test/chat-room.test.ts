import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CHAT_LIMITS } from "@safecrack/shared/chat";
import { describe, expect, it, vi } from "vitest";
import { chatRoom } from "../src/chat/access";
import { safety } from "../src/chat/deps";
import type { ChatRoom } from "../src/realtime/chat-room";
import { randomAddress } from "./helpers";
import { cid, connectRoom, say, until } from "./chat-helpers";

let k = 0;
/** A public room of its own (any 2 to 10 char symbol is a valid asset ref for the object). */
const fresh = () => `asset:T${++k}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;

describe("ChatRoom: sockets, sending, ordering", () => {
  it("sends hello and delivers a message to both sides in order", async () => {
    const r = fresh();
    const a = randomAddress();
    const b = randomAddress();
    const ca = await connectRoom(r, a);
    const cb = await connectRoom(r, b);
    const [helloA] = await ca.resume();
    await cb.resume();
    expect(helloA.t).toBe("hello");
    expect(helloA).toMatchObject({ head_seq: 0, can_write: true, you: a });
    say(ca, "first");
    await until(() => cb.of("msg").length === 1);
    say(cb, "second");
    await until(() => ca.of("msg").length === 2);
    expect(ca.of("msg").map((m) => [m.seq, m.text, m.from])).toEqual([
      [1, "first", a],
      [2, "second", b],
    ]);
    expect(cb.of("msg").map((m) => m.seq)).toEqual([1, 2]);
  });

  it("stores a retried cid once and answers with the original", async () => {
    const r = fresh();
    const a = randomAddress();
    const ca = await connectRoom(r, a);
    await ca.resume();
    const id = cid();
    ca.send({ t: "send", cid: id, text: "hello" });
    await until(() => ca.of("msg").length === 1);
    ca.send({ t: "send", cid: id, text: "hello" });
    await until(() => ca.of("msg").length === 2);
    expect(ca.of("msg").map((m) => m.seq)).toEqual([1, 1]);
    const res = await chatRoom(env, r).fetch("https://chat-room/history");
    expect(((await res.json()) as { messages: unknown[] }).messages).toHaveLength(1);
  });

  it("refuses empty, oversize and too-many-line messages with a code", async () => {
    const r = fresh();
    const ca = await connectRoom(r, randomAddress());
    await ca.resume();
    say(ca, "   ");
    say(ca, "x".repeat(CHAT_LIMITS.textMax + 1));
    say(ca, "a\nb\nc\nd\ne\nf\ng\nh");
    await until(() => ca.of("error").length === 3);
    expect(ca.of("error").map((e) => e.code)).toEqual(["empty", "too_long", "too_many_lines"]);
    expect(ca.of("msg")).toHaveLength(0);
  });

  it("answers bad frames with bad_frame and closes oversize frames with 1009", async () => {
    const ca = await connectRoom(fresh(), randomAddress());
    await ca.resume();
    ca.ws.send("not json");
    ca.send({ t: "nope" });
    await until(() => ca.of("error").length === 2);
    expect(ca.of("error")[0].code).toBe("bad_frame");
    ca.ws.send(JSON.stringify({ t: "send", cid: cid(), text: "x".repeat(5000) }));
    await until(() => ca.closed() !== null);
    expect(ca.closed()).toBe(1009);
  });

  it("lets a signed-out reader watch but not write", async () => {
    const r = fresh();
    const w = await connectRoom(r, randomAddress());
    const anon = await connectRoom(r, null);
    const [hello] = await anon.resume();
    expect(hello.can_write).toBe(false);
    await w.resume();
    say(w, "hi all");
    await until(() => anon.of("msg").length === 1);
    say(anon, "let me in");
    await until(() => anon.of("error").length === 1);
    expect(anon.of("error")[0].code).toBe("read_only");
  });

  it("two sockets of one wallet both receive; a third is refused", async () => {
    const r = fresh();
    const a = randomAddress();
    const t1 = await connectRoom(r, a);
    const t2 = await connectRoom(r, a);
    await t1.resume();
    await t2.resume();
    const other = await connectRoom(r, randomAddress());
    await other.resume();
    say(other, "ping");
    await until(() => t1.of("msg").length === 1 && t2.of("msg").length === 1);
    const res = await chatRoom(env, r).fetch("https://chat-room/ws", {
      headers: { Upgrade: "websocket", "x-chat-wallet": a, "x-chat-write": "" },
    });
    expect(res.status).toBe(429);
  });
});

describe("ChatRoom: resume and history", () => {
  async function seeded(n: number) {
    const r = fresh();
    const a = randomAddress();
    const ca = await connectRoom(r, a);
    await ca.resume();
    await runInDurableObject(chatRoom(env, r), async (o: ChatRoom) => {
      for (let i = 1; i <= n; i++) await o.system(`line ${i}`);
    });
    return { r, ca };
  }

  it("replays exactly the missed messages, in order, once", async () => {
    const { r } = await seeded(6);
    const late = await connectRoom(r, randomAddress());
    const got = await late.resume(3);
    expect(got.filter((m) => m.t === "msg").map((m) => m.seq)).toEqual([4, 5, 6]);
    expect(got.some((m) => m.t === "snapshot")).toBe(false);
  });

  it("sends a snapshot of the last page when the gap is over 200", async () => {
    const { r } = await seeded(CHAT_LIMITS.resumeMaxGap + 20);
    const late = await connectRoom(r, randomAddress());
    const got = await late.resume(5);
    const snap = got.find((m) => m.t === "snapshot");
    expect(snap.head_seq).toBe(CHAT_LIMITS.resumeMaxGap + 20);
    expect(snap.messages).toHaveLength(CHAT_LIMITS.pageSize);
    expect(snap.messages.at(-1).seq).toBe(snap.head_seq);
  });

  it("pages history backwards and forwards", async () => {
    const { r } = await seeded(70);
    const stub = chatRoom(env, r);
    const last = (await (await stub.fetch("https://chat-room/history")).json()) as {
      messages: { seq: number }[];
    };
    expect(last.messages.map((m) => m.seq)[0]).toBe(21);
    expect(last.messages).toHaveLength(50);
    const older = (await (await stub.fetch("https://chat-room/history?before_seq=21")).json()) as {
      messages: { seq: number }[];
    };
    expect(older.messages.map((m) => m.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const after = (await (await stub.fetch("https://chat-room/history?after_seq=65")).json()) as {
      messages: { seq: number }[];
    };
    expect(after.messages.map((m) => m.seq)).toEqual([66, 67, 68, 69, 70]);
  });

  it("keeps only the last `keep` messages in a public room (a ring)", async () => {
    const r = fresh();
    await runInDurableObject(chatRoom(env, r), async (o: ChatRoom) => {
      for (let i = 1; i <= CHAT_LIMITS.publicKeep + 40; i++) await o.system(`m${i}`);
    });
    const rows = await runInDurableObject(chatRoom(env, r), (_o, state) =>
      state.storage.sql.exec("SELECT COUNT(*) AS n FROM msgs").one(),
    );
    expect(rows.n).toBe(CHAT_LIMITS.publicKeep);
    const res = (await (await chatRoom(env, r).fetch("https://chat-room/history")).json()) as {
      head_seq: number;
      messages: { seq: number }[];
    };
    expect(res.head_seq).toBe(CHAT_LIMITS.publicKeep + 40);
    expect(res.messages.at(-1)?.seq).toBe(CHAT_LIMITS.publicKeep + 40);
  });

  it("finds the true head after the object is rebuilt (hibernation)", async () => {
    const { r } = await seeded(40); // past one 32-message checkpoint, not on it
    await runInDurableObject(chatRoom(env, r), (o: ChatRoom) => {
      // What a wake-up loses: everything in memory.
      const x = o as unknown as Record<string, unknown>;
      x.meta = null;
      x.headSeq = null;
      x.recent = null;
    });
    const late = await connectRoom(r, randomAddress());
    const [hello] = await late.resume();
    expect(hello.head_seq).toBe(40);
    await runInDurableObject(chatRoom(env, r), async (o: ChatRoom) => {
      const m = await o.system("after wake");
      expect(m?.seq).toBe(41);
    });
  });
});

describe("ChatRoom: limits and strikes", () => {
  it("rate limits sends (5 per 10 s) and tells the client when to retry", async () => {
    const r = fresh();
    const ca = await connectRoom(r, randomAddress());
    await ca.resume();
    for (let i = 0; i < 6; i++) say(ca, `m${i}`);
    await until(() => ca.of("error").length === 1);
    expect(ca.of("msg")).toHaveLength(5);
    expect(ca.of("error")[0]).toMatchObject({ code: "rate" });
    expect(ca.of("error")[0].retry_ms).toBeGreaterThan(0);
  });

  it("slow mode in global: a second message inside 3 s is refused", async () => {
    const ca = await connectRoom("global", randomAddress());
    await ca.resume();
    say(ca, "one");
    say(ca, "two");
    await until(() => ca.of("error").length === 1);
    expect(ca.of("error")[0].code).toBe("slow");
    expect(ca.of("msg")).toHaveLength(1);
  });

  it("three limit hits in 5 minutes disconnect and start a 60 s cooldown", async () => {
    const r = fresh();
    const a = randomAddress();
    const ca = await connectRoom(r, a);
    await ca.resume();
    for (let i = 0; i < 12; i++) say(ca, `spam ${i}`);
    await until(() => ca.closed() !== null);
    expect(ca.closed()).toBe(4008);
    expect(ca.of("error").some((e) => e.code === "cooldown")).toBe(true);
    const res = await chatRoom(env, r).fetch("https://chat-room/ws", {
      headers: { Upgrade: "websocket", "x-chat-wallet": a, "x-chat-write": "" },
    });
    expect(res.status).toBe(429);
  });

  it("typing: broadcast to others, throttled by the client, expires after 5 s", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const r = fresh();
      const a = randomAddress();
      const ca = await connectRoom(r, a);
      const cb = await connectRoom(r, randomAddress());
      await ca.resume();
      await cb.resume();
      ca.send({ t: "typing" });
      await until(() => cb.of("typing").length === 1);
      expect(cb.of("typing")[0].who).toEqual([a]);
      vi.setSystemTime(Date.now() + 6_000);
      await runInDurableObject(chatRoom(env, r), (o: ChatRoom) => o.alarm());
      await until(() => cb.of("typing").length === 2);
      expect(cb.of("typing")[1].who).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ChatRoom: zombies, presence, D1 batches", () => {
  it("closes a socket silent for 90 s on the alarm", async () => {
    const r = fresh();
    const ca = await connectRoom(r, randomAddress());
    await ca.resume();
    await runInDurableObject(chatRoom(env, r), async (o: ChatRoom) => {
      o.idleMs = -1; // everything counts as silent
      await o.alarm();
    });
    await until(() => ca.closed() !== null);
    expect(ca.closed()).toBe(1001);
  });

  it("a room with no sockets schedules no alarm", async () => {
    const r = fresh();
    const ca = await connectRoom(r, randomAddress());
    await ca.resume();
    ca.ws.close();
    await until(() => ca.closed() !== null);
    await runInDurableObject(chatRoom(env, r), async (o: ChatRoom, state) => {
      await state.storage.deleteAlarm();
      await o.alarm();
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it("writes head_seq to D1 once per flush, not per message, and retries when D1 fails", async () => {
    const r = fresh();
    await env.DB.prepare(
      "INSERT OR IGNORE INTO chat_rooms (id, kind, ref, created_at, updated_at) VALUES (?, 'asset', ?, 1, 1)",
    )
      .bind(r, r.slice(6))
      .run();
    const ca = await connectRoom(r, randomAddress());
    await ca.resume();
    const head = () =>
      env.DB.prepare("SELECT head_seq FROM chat_rooms WHERE id = ?")
        .bind(r)
        .first<{ head_seq: number }>();
    const spy = vi.spyOn(env.DB, "batch").mockRejectedValueOnce(new Error("d1 down"));
    for (let i = 0; i < 3; i++) say(ca, `m${i}`);
    await until(() => ca.of("msg").length === 3); // live delivery doesn't depend on D1
    await runInDurableObject(chatRoom(env, r), async (o: ChatRoom) => {
      const x = o as unknown as { meta: { flushedAt: number } };
      x.meta.flushedAt = 0;
      await o.alarm(); // D1 throws: nothing written
    });
    expect((await head())?.head_seq).toBe(0);
    await runInDurableObject(chatRoom(env, r), async (o: ChatRoom) => {
      await o.alarm(); // retried: the mock only failed once, but flushedAt was kept
    });
    spy.mockRestore();
    expect((await head())?.head_seq).toBe(3);
  });

  it("writes a reader's marker to D1 when they leave (groups); public rooms never do", async () => {
    const now = Math.floor(Date.now() / 1000);
    const a = randomAddress();
    const g = `group:rd${Math.random().toString(36).slice(2, 8)}`;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO chat_rooms (id, kind, ref, created_at, updated_at) VALUES (?1, 'group', ?2, 1, 1)",
      ).bind(g, g.slice(6)),
      env.DB.prepare(
        "INSERT INTO chat_members (room_id, wallet, role, status, created_at, updated_at) VALUES (?, ?, 'member', 'active', ?3, ?3)",
      ).bind(g, a, now),
    ]);
    const ca = await connectRoom(g, a);
    await ca.resume();
    await runInDurableObject(chatRoom(env, g), async (o: ChatRoom) => {
      await o.system("one");
      await o.system("two");
    });
    await until(() => ca.of("msg").length === 2);
    ca.send({ t: "read", upto: 2 });
    await new Promise((x) => setTimeout(x, 20));
    ca.ws.close();
    await until(() => ca.closed() !== null);
    await new Promise((x) => setTimeout(x, 50));
    const row = await env.DB.prepare(
      "SELECT last_read_seq FROM chat_members WHERE room_id = ? AND wallet = ?",
    )
      .bind(g, a)
      .first<{ last_read_seq: number }>();
    expect(row?.last_read_seq).toBe(2);

    // A public room: the same read, no row.
    const r = fresh();
    const cp = await connectRoom(r, a);
    await cp.resume();
    await runInDurableObject(chatRoom(env, r), async (o: ChatRoom) => {
      await o.system("one");
    });
    await until(() => cp.of("msg").length === 1);
    cp.send({ t: "read", upto: 1 });
    cp.ws.close();
    await until(() => cp.closed() !== null);
    await new Promise((x) => setTimeout(x, 50));
    const none = await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_members WHERE room_id = ?")
      .bind(r)
      .first<{ n: number }>();
    expect(none?.n).toBe(0);
  });
});

describe("ChatRoom: safety", () => {
  it("does not broadcast a held message; only its author sees it", async () => {
    const r = fresh();
    const a = randomAddress();
    const ca = await connectRoom(r, a);
    const cb = await connectRoom(r, randomAddress());
    await ca.resume();
    await cb.resume();
    const check = vi
      .spyOn(safety, "checkContent")
      .mockResolvedValueOnce({ verdict: "hold", labels: ["spam"], score: 0.5 });
    const held = vi.spyOn(safety, "reportHeld");
    say(ca, "buy my coin");
    await until(() => ca.of("held").length === 1);
    expect(held).toHaveBeenCalled();
    expect(ca.of("held")[0].id).toMatch(/#h1$/);
    expect(cb.of("msg")).toHaveLength(0);
    // The author reconnecting still sees it; a stranger doesn't.
    const again = await connectRoom(r, a);
    await again.resume();
    expect(again.of("held")).toHaveLength(1);
    const other = await connectRoom(r, randomAddress());
    await other.resume();
    expect(other.of("held")).toHaveLength(0);
    check.mockRestore();
    held.mockRestore();
  });

  it("a blocked message gets blocked_content and is not stored", async () => {
    const r = fresh();
    const ca = await connectRoom(r, randomAddress());
    await ca.resume();
    const check = vi
      .spyOn(safety, "checkContent")
      .mockResolvedValueOnce({ verdict: "block", labels: [], score: 0.9 });
    say(ca, "nope");
    await until(() => ca.of("error").length === 1);
    expect(ca.of("error")[0].code).toBe("blocked_content");
    check.mockRestore();
  });

  it("a sanctioned wallet can't post", async () => {
    const ca = await connectRoom(fresh(), randomAddress());
    await ca.resume();
    const p = vi
      .spyOn(safety, "canPostIn")
      .mockResolvedValueOnce({ ok: false, reason: "sanctioned" });
    say(ca, "hi");
    await until(() => ca.of("error").length === 1);
    expect(ca.of("error")[0].code).toBe("sanctioned");
    p.mockRestore();
  });

  it("remove() sends del and tombstones; restore() brings the text back", async () => {
    const r = fresh();
    const ca = await connectRoom(r, randomAddress());
    await ca.resume();
    say(ca, "oops");
    await until(() => ca.of("msg").length === 1);
    const stub = chatRoom(env, r);
    expect(await stub.remove(1)).toBe(true);
    await until(() => ca.of("del").length === 1);
    expect(ca.of("del")[0]).toMatchObject({ seq: 1 });
    const h = (await (await stub.fetch("https://chat-room/history")).json()) as {
      messages: { text: string; deleted?: boolean }[];
    };
    expect(h.messages[0]).toMatchObject({ text: "", deleted: true });
    expect(await stub.remove(1)).toBe(true); // idempotent
    await stub.restore(1);
    await until(() => ca.of("msg").length === 2);
    expect(ca.of("msg")[1].text).toBe("oops");
  });

  it("prunes all expired author-deleted originals across bounded ticks", async () => {
    const stub = chatRoom(env, fresh());
    const count = CHAT_LIMITS.removalLog + 3;
    await runInDurableObject(stub, async (o: ChatRoom, state) => {
      for (let seq = 1; seq <= count; seq++) {
        await o.system(`evidence ${seq}`, { quiet: true });
        expect(await o.remove(seq, false, { dropOriginal: true })).toBe(true);
      }
      expect(await o.restore(1)).toBe(false);
      expect(await o.restore(count)).toBe(false);
      expect(await o.getMessage(1)).toMatchObject({ orig: "evidence 1", deleted: true });
      const old = Date.now() - 8 * 86_400_000;
      state.storage.sql.exec(
        "UPDATE msgs SET body = json_set(body, '$.removedAt', ?) WHERE seq < ?",
        old,
        count,
      );
    });
    const now = Math.floor(Date.now() / 1000);
    const cutoffs = { removed: now - 30 * 86_400, held: now - 14 * 86_400 };
    expect(await stub.prune(cutoffs, 2)).toBe(2);
    expect(await stub.prune(cutoffs, count)).toBe(count - 3);
    expect(await stub.prune(cutoffs, count)).toBe(0);
    expect(await stub.getMessage(1)).not.toHaveProperty("orig");
    expect(await stub.getMessage(count - 1)).not.toHaveProperty("orig");
    expect(await stub.getMessage(count)).toMatchObject({ orig: `evidence ${count}` });
    expect(await stub.restore(count)).toBe(false);
  });

  it("an author deleting after a moderator removal keeps the moderator's window and restore", async () => {
    const stub = chatRoom(env, fresh());
    await stub.system("example");
    expect(await stub.remove(1)).toBe(true);
    expect(await stub.remove(1, false, { dropOriginal: true })).toBe(true);
    expect(await stub.getMessage(1)).toMatchObject({ orig: "example", text: "", deleted: true });
    // 8 days on: an author's own delete would be gone, a moderator removal still is not.
    await runInDurableObject(stub, async (_o, state) => {
      state.storage.sql.exec(
        "UPDATE msgs SET body = json_set(body, '$.removedAt', ?) WHERE seq = 1",
        Date.now() - 8 * 86_400_000,
      );
    });
    const now = Math.floor(Date.now() / 1000);
    expect(await stub.prune({ removed: now - 30 * 86_400, held: now - 14 * 86_400 }, 10)).toBe(0);
    expect(await stub.getMessage(1)).toMatchObject({ orig: "example" });
    expect(await stub.restore(1)).toBe(true);
  });

  it("a legacy author tombstone (flag only in the removal log) is neither restored nor shown to moderators past 7 days", async () => {
    const stub = chatRoom(env, fresh());
    await stub.system("legacy");
    const old = Date.now() - 8 * 86_400_000;
    await runInDurableObject(stub, async (o: ChatRoom, state) => {
      // The old layout: no removedAt or authorDeleted on the row, the log has `at` and `ad`.
      state.storage.sql.exec(
        "UPDATE msgs SET body = json_set(body, '$.orig', body ->> 'text', '$.text', '', '$.deleted', json('true')) WHERE seq = 1",
      );
      // biome-ignore lint/suspicious/noExplicitAny: private on purpose
      const r = o as any;
      r.state().removed = [{ seq: 1, id: r.rawRange(1, 1)[0].id, at: old, ad: 1 }];
      r.saveMeta();
    });
    expect(await stub.restore(1)).toBe(false);
    expect(await stub.getMessage(1)).not.toHaveProperty("orig");
    const now = Math.floor(Date.now() / 1000);
    expect(await stub.prune({ removed: now - 30 * 86_400, held: now - 14 * 86_400 }, 10)).toBe(1);
    expect(await stub.getMessage(1)).not.toHaveProperty("orig");
  });

  it("fails closed when profile cards can't load: nobody is shown under an alias", async () => {
    const stub = chatRoom(env, fresh());
    const wallet = randomAddress();
    await runInDurableObject(stub, async (o: ChatRoom) => {
      // biome-ignore lint/suspicious/noExplicitAny: private on purpose
      const r = o as any;
      const real = r.env;
      r.env = {
        ...real,
        DB: {
          prepare() {
            throw new Error("d1 down");
          },
          batch() {
            throw new Error("d1 down");
          },
        },
      };
      try {
        const msg = r.store({ from: wallet, text: "hello" });
        expect(await r.views([msg])).toEqual([]);
        expect(r.known(wallet)).toBe(false);
      } finally {
        r.env = real;
      }
      const msg = r.rawRange(1, 1)[0];
      expect((await r.views([msg])).map((m: { text: string }) => m.text)).toEqual(["hello"]);
    });
  });

  it("drops legacy originals with unknown removal history without restoring them", async () => {
    const stub = chatRoom(env, fresh());
    await stub.system("legacy");
    await runInDurableObject(stub, async (_room, state) => {
      state.storage.sql.exec(
        "UPDATE msgs SET body = json_set(body, '$.orig', body ->> 'text', '$.text', '', '$.deleted', json('true')) WHERE seq = 1",
      );
    });
    expect(await stub.restore(1)).toBe(false);
    const now = Math.floor(Date.now() / 1000);
    expect(await stub.prune({ removed: now - 30 * 86_400, held: now - 14 * 86_400 }, 10)).toBe(1);
    expect(await stub.getMessage(1)).not.toHaveProperty("orig");
  });

  it("read-only and locked rooms refuse sends; staff can still post in read-only", async () => {
    const r = fresh();
    const staff = await connectRoom(r, randomAddress(), {
      "x-chat-readonly": "1",
      "x-chat-staff": "1",
      "x-chat-write": "read_only",
    });
    const user = await connectRoom(r, randomAddress(), {
      "x-chat-readonly": "1",
      "x-chat-write": "",
    });
    await staff.resume();
    await user.resume();
    say(user, "hi");
    say(staff, "announcement");
    await until(() => user.of("error").length === 1 && user.of("msg").length === 1);
    expect(user.of("error")[0].code).toBe("read_only");
    await chatRoom(env, r).setState("locked", true);
    await until(() => user.of("state").length === 1);
    say(staff, "later");
    await until(() => staff.of("error").length === 1);
    expect(staff.of("error")[0].code).toBe("read_only");
  });

  it("storage failure answers with an error frame and keeps the socket", async () => {
    const r = fresh();
    const ca = await connectRoom(r, randomAddress());
    await ca.resume();
    await runInDurableObject(chatRoom(env, r), (o: ChatRoom) => {
      (o as unknown as { writeMessage: () => void }).writeMessage = () => {
        throw new Error("sqlite full");
      };
    });
    say(ca, "hello");
    await until(() => ca.of("error").length === 1);
    expect(ca.of("error")[0]).toMatchObject({ code: "storage" });
    expect(ca.closed()).toBeNull();
  });
});
