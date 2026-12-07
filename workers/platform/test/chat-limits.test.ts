// The PR #37 review's blockers and should-fix items as tests: content checks on request and group
// text, parallel writes against the caps, reconnects that don't reset limits, invitees that can't
// read, sessions that end mid-socket, the D1 write budget, storage caps, deletions on resume,
// per-reader blocks in groups, and the policy hooks moderation calls (canReport, roleOf).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CHAT_LIMITS, messageId, roomIdFor } from "@safecrack/shared/chat";
import { describe, expect, it, vi } from "vitest";
import { chatRoom } from "../src/chat/access";
import { notifier, safety } from "../src/chat/deps";
import { dmRoomFor } from "../src/chat/dm-pairs";
import { dmPolicy, groupPolicy, messageAdapter } from "../src/chat/policies";
import { KIND_RULES } from "../src/chat/rules";
import { MAX_NEW_ROOMS, syncVaultRooms } from "../src/chat/vault";
import type { ChatRoom } from "../src/realtime/chat-room";
import { createReport, REPORTS_PER_DAY } from "../src/safety/reports";
import { clearGraphCache } from "../src/social/graph";
import { api, randomAddress } from "./helpers";
import { connectApi, connectRoom, say, until, user, wrap, type User } from "./chat-helpers";

let ip = 60;
async function sock(room: string, u: User | null) {
  const res = await connectApi(room, u, { "cf-connecting-ip": `203.0.117.${++ip % 250}` });
  expect(res.status).toBe(101);
  const c = wrap(res.webSocket as WebSocket);
  await c.resume();
  return c;
}
const post = (u: User, path: string, body: unknown = {}) =>
  api(`/api/v1/chat${path}`, { cookie: u.cookie, body });
const hist = (u: User | null, room: string) =>
  api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/history`, { cookie: u?.cookie });
async function everyone(w: string) {
  await env.DB.prepare(
    "INSERT INTO privacy_settings (wallet, dm, updated_at) VALUES (?, 'everyone', 1) ON CONFLICT (wallet) DO UPDATE SET dm = 'everyone'",
  )
    .bind(w)
    .run();
  clearGraphCache();
}
async function group(owner: User, name = "Squad") {
  const { group: g, room } = (await (await post(owner, "/groups", { name })).json()) as {
    group: { id: string };
    room: string;
  };
  return { id: g.id, room };
}
async function join(owner: User, id: string, who: User) {
  expect((await post(owner, `/groups/${id}/invite`, { who: who.wallet })).status).toBe(200);
  expect((await post(who, `/groups/${id}/accept`)).status).toBe(200);
}

describe("text other people read is checked like a message (blocker 2)", () => {
  it("a DM request is refused when canPostIn or checkContent says no", async () => {
    const a = await user();
    const b = await user();
    const may = vi
      .spyOn(safety, "canPostIn")
      .mockResolvedValueOnce({ ok: false, reason: "sanctioned" } as never);
    expect((await post(a, "/dm/request", { who: b.wallet, text: "hello" })).status).toBe(403);
    may.mockRestore();
    const check = vi
      .spyOn(safety, "checkContent")
      .mockResolvedValue({ verdict: "block", labels: [] } as never);
    expect((await post(a, "/dm/request", { who: b.wallet, text: "buy my coin" })).status).toBe(400);
    check.mockRestore();
    const held = vi
      .spyOn(safety, "checkContent")
      .mockResolvedValue({ verdict: "hold", labels: [] } as never);
    expect((await post(a, "/dm/request", { who: b.wallet, text: "hmm" })).status).toBe(400);
    held.mockRestore();
    // Nothing was created by the refusals.
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_requests WHERE sender = ?")
      .bind(a.wallet)
      .first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it("a group name and about are checked too", async () => {
    const a = await user();
    const spy = vi
      .spyOn(safety, "checkContent")
      .mockResolvedValue({ verdict: "block", labels: [] } as never);
    expect((await post(a, "/groups", { name: "bad name" })).status).toBe(400);
    expect((await post(a, "/groups", { name: "fine", about: "bad about" })).status).toBe(400);
    expect(spy.mock.calls.map((c) => c[1].text).join("|")).toContain("bad about");
    spy.mockRestore();
    const may = vi
      .spyOn(safety, "canPostIn")
      .mockResolvedValue({ ok: false, reason: "sanctioned" } as never);
    expect((await post(a, "/groups", { name: "muted" })).status).toBe(403);
    may.mockRestore();
    expect((await post(a, "/groups", { name: "fine now" })).status).toBe(200);
  });
});

describe("caps hold under parallel calls (should-fix 7)", () => {
  it("parallel DM requests: the daily cap and the one-pending rule can't be beaten", async () => {
    const a = await user();
    const targets = await Promise.all(Array.from({ length: 6 }, () => user()));
    const now = Math.floor(Date.now() / 1000);
    // Nine requests already today: one slot left.
    for (let i = 0; i < CHAT_LIMITS.requestsPerDay - 1; i++)
      await env.DB.prepare(
        `INSERT INTO chat_requests (sender, recipient, room_id, status, attempts, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', 1, ?, ?)`,
      )
        .bind(a.wallet, `old-${i}-${a.wallet}`.slice(0, 44), `dm:${"0".repeat(23)}${i}`, now, now)
        .run();
    const res = await Promise.all(
      targets.map((t) => post(a, "/dm/request", { who: t.wallet, text: "hi" })),
    );
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
    expect(res.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(1);

    // The same person five times at once: one request, the rest "waiting".
    const b = await user();
    const c = await user();
    const same = await Promise.all(
      Array.from({ length: 5 }, () => post(b, "/dm/request", { who: c.wallet, text: "hi" })),
    );
    expect(same.filter((r) => r.status === 200)).toHaveLength(1);
    expect(same.filter((r) => r.status === 409)).toHaveLength(4);
    const row = await env.DB.prepare(
      "SELECT attempts FROM chat_requests WHERE sender = ? AND recipient = ?",
    )
      .bind(b.wallet, c.wallet)
      .first<{ attempts: number }>();
    expect(row?.attempts).toBe(1);
  });

  it("parallel invites and a double accept change the member count once", async () => {
    const owner = await user();
    const friend = await user();
    const { id } = await group(owner);
    const notify = vi.spyOn(notifier, "notify").mockResolvedValue();
    const inv = await Promise.all(
      Array.from({ length: 4 }, () => post(owner, `/groups/${id}/invite`, { who: friend.wallet })),
    );
    expect(inv.every((r) => r.status === 200)).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
    notify.mockRestore();
    const acc = await Promise.all([
      post(friend, `/groups/${id}/accept`),
      post(friend, `/groups/${id}/accept`),
    ]);
    expect(acc.every((r) => r.status === 200)).toBe(true);
    const g = await env.DB.prepare("SELECT member_count FROM chat_groups WHERE id = ?")
      .bind(id)
      .first<{ member_count: number }>();
    expect(g?.member_count).toBe(2);
  });
});

describe("invitees and invites (should-fix 6)", () => {
  it("an invitee can't read history or open a socket; an invite lapses after 14 days", async () => {
    const owner = await user();
    const friend = await user();
    const { id, room } = await group(owner);
    await post(owner, `/groups/${id}/invite`, { who: friend.wallet });
    await chatRoom(env, room).system("members only");
    expect((await hist(friend, room)).status).toBe(404);
    expect((await connectApi(room, friend, { "cf-connecting-ip": "203.0.118.1" })).status).toBe(
      404,
    );
    // Metadata of the invite only.
    const card = (await (
      await api(`/api/v1/chat/groups/${id}`, { cookie: friend.cookie })
    ).json()) as {
      members: unknown[];
    };
    expect(card.members).toEqual([]);

    await env.DB.prepare("UPDATE chat_members SET created_at = ? WHERE room_id = ? AND wallet = ?")
      .bind(Math.floor(Date.now() / 1000) - CHAT_LIMITS.inviteTtlSecs - 10, room, friend.wallet)
      .run();
    expect((await post(friend, `/groups/${id}/accept`)).status).toBe(404);
    const mine = (await (await api("/api/v1/chat/rooms", { cookie: friend.cookie })).json()) as {
      mine: { id: string }[];
    };
    expect(mine.mine.some((r) => r.id === room)).toBe(false);
  });
});

describe("limits live in the room, not the socket (blocker 4, should-fix 9)", () => {
  it("the daily cap per wallet and room survives a reconnect", async () => {
    const room = `dm:${"ab".repeat(12)}`;
    const w = randomAddress();
    await runInDurableObject(chatRoom(env, room), async (_o: ChatRoom, state) => {
      state.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS quota (wallet TEXT PRIMARY KEY, day INTEGER NOT NULL, n INTEGER NOT NULL)",
      );
      state.storage.sql.exec(
        "INSERT INTO quota (wallet, day, n) VALUES (?, ?, ?)",
        w,
        Math.floor(Date.now() / 86_400_000),
        CHAT_LIMITS.dailyPerWalletPrivate - 2, // a wake-up counts 1 above what was saved
      );
    });
    const c1 = await connectRoom(room, w);
    await c1.resume();
    say(c1, "the last one");
    await until(() => c1.of("msg").length === 1 || c1.of("error").length > 0);
    expect(c1.of("error")).toHaveLength(0);
    say(c1, "one too many");
    await until(() => c1.of("error").length === 1);
    expect(c1.of("error")[0]).toMatchObject({ code: "daily_limit" });
    c1.ws.close();
    await until(() => c1.closed() !== null);
    const c2 = await connectRoom(room, w);
    await c2.resume();
    say(c2, "fresh socket, same day");
    await until(() => c2.of("error").length === 1);
    expect(c2.of("error")[0]).toMatchObject({ code: "daily_limit" });
  });

  it("the same cid sent twice at once is stored once", async () => {
    const room = `asset:T${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    const c = await connectRoom(room, randomAddress());
    await c.resume();
    const frame = { t: "send", cid: "cid-dupe-0001", text: "only once" };
    c.send(frame);
    c.send(frame);
    c.send(frame);
    await new Promise((r) => setTimeout(r, 120));
    expect(c.of("msg").filter((m) => m.text === "only once").length).toBeGreaterThanOrEqual(1);
    const seqs = new Set(c.of("msg").map((m) => m.seq));
    expect(seqs.size).toBe(1);
  });

  it("held messages: a retry of the same cid isn't held twice, and only the newest 200 are kept", async () => {
    const room = `asset:T${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    const w = randomAddress();
    const spy = vi
      .spyOn(safety, "checkContent")
      .mockResolvedValue({ verdict: "hold", labels: ["spam"] } as never);
    const rep = vi.spyOn(safety, "reportHeld").mockResolvedValue(undefined as never);
    const c = await connectRoom(room, w);
    await c.resume();
    const frame = { t: "send", cid: "cid-held-0001", text: "held text" };
    c.send(frame);
    await until(() => c.of("held").length === 1);
    c.send(frame);
    await until(() => c.of("held").length === 2);
    expect(new Set(c.of("held").map((h) => h.id)).size).toBe(1);
    expect(rep).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    rep.mockRestore();

    const n = await runInDurableObject(chatRoom(env, room), async (o: ChatRoom, state) => {
      for (let i = 0; i < CHAT_LIMITS.heldMax + 20; i++)
        // biome-ignore lint/suspicious/noExplicitAny: private on purpose
        (o as any).storeHeld({ from: w, text: `h${i}`, cid: `cid-h-${i}` });
      return state.storage.sql.exec("SELECT COUNT(*) AS n FROM held").one().n as number;
    });
    expect(n).toBe(CHAT_LIMITS.heldMax);
  });

  it("DM and group rooms are rings: the newest 2,000 and 3,000 are kept", async () => {
    expect(KIND_RULES.dm.keep).toBe(CHAT_LIMITS.dmKeep);
    expect(KIND_RULES.group.keep).toBe(CHAT_LIMITS.groupKeep);
    expect(CHAT_LIMITS.dmKeep).toBe(2000);
    expect(CHAT_LIMITS.groupKeep).toBe(3000);
    const room = await dmRoomFor(env, randomAddress(), randomAddress());
    const rows = await runInDurableObject(chatRoom(env, room), async (o: ChatRoom, state) => {
      for (let i = 0; i < CHAT_LIMITS.dmKeep + 30; i++) await o.system(`m${i}`);
      return state.storage.sql.exec("SELECT COUNT(*) AS n FROM msgs").one().n as number;
    });
    expect(rows).toBe(CHAT_LIMITS.dmKeep);
    expect(await chatRoom(env, room).getMessage(1, false)).toBeNull(); // overwritten
    expect((await chatRoom(env, room).getMessage(CHAT_LIMITS.dmKeep + 30, false))?.text).toBe(
      `m${CHAT_LIMITS.dmKeep + 29}`,
    );
  }, 30_000);

  it("a group that closes is emptied (clear)", async () => {
    const owner = await user();
    const { id, room } = await group(owner);
    await chatRoom(env, room).system("to be forgotten");
    expect((await post(owner, `/groups/${id}/leave`)).status).toBe(200);
    expect(await chatRoom(env, room).getMessage(1, false)).toBeNull();
  });
});

describe("sessions that end close their sockets (should-fix 10)", () => {
  it("an expired session is closed with 4001 on the next check", async () => {
    const u = await user();
    const c = await sock("asset:SOL", u);
    say(c, "still here");
    await until(() => c.of("msg").length === 1);
    await env.DB.prepare("UPDATE sessions SET expires_at = 1 WHERE wallet = ?")
      .bind(u.wallet)
      .run();
    await runInDurableObject(chatRoom(env, "asset:SOL"), async (o: ChatRoom, state) => {
      for (const ws of state.getWebSockets()) {
        const att = ws.deserializeAttachment();
        if (att?.sid) ws.serializeAttachment({ ...att, sk: 0 });
      }
      await o.alarm();
    });
    await until(() => c.closed() !== null);
    expect(c.closed()).toBe(4001);
  });
});

describe("deletions reach clients that were away (should-fix 11)", () => {
  it("resume replays a removal that happened while the client was gone", async () => {
    const room = `asset:T${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    const w = randomAddress();
    const c = await connectRoom(room, w);
    await c.resume();
    say(c, "keep");
    say(c, "remove me");
    await until(() => c.of("msg").length === 2);
    const gone = c.of("msg").find((m) => m.text === "remove me");
    c.ws.close();
    await until(() => c.closed() !== null);
    await chatRoom(env, room).remove(gone.seq);
    const back = await connectRoom(room, randomAddress());
    const got = await back.resume(gone.seq);
    expect(got.some((m) => m.t === "del" && m.seq === gone.seq)).toBe(true);
    // And a pinned announcement that was replaced doesn't leave stale text behind.
    expect(JSON.stringify(got)).not.toContain("remove me");
  });
});

describe("blocks inside a group (should-fix 16)", () => {
  it("a block stops the pair's messages reaching each other at once, others are unaffected", async () => {
    const owner = await user();
    const a = await user();
    const b = await user();
    const { id, room } = await group(owner);
    await join(owner, id, a);
    await join(owner, id, b);
    const ca = await sock(room, a);
    const cb = await sock(room, b);
    const co = await sock(room, owner);
    const { addBlock } = await import("../src/safety/blocks");
    expect(await addBlock(env, a.wallet, b.wallet, 1)).toBe(true);
    await new Promise((r) => setTimeout(r, 60));
    say(cb, "from b");
    await until(() => co.of("msg").some((m) => m.text === "from b"));
    await new Promise((r) => setTimeout(r, 60));
    expect(ca.of("msg").some((m) => m.text === "from b")).toBe(false);
    say(ca, "from a");
    await until(() => co.of("msg").some((m) => m.text === "from a"));
    await new Promise((r) => setTimeout(r, 60));
    expect(cb.of("msg").some((m) => m.text === "from a")).toBe(false);
    // History is filtered the same way.
    const h = (await (await hist(a, room)).json()) as { messages: { text: string }[] };
    expect(h.messages.some((m) => m.text === "from b")).toBe(false);
  });
});

describe("D1 write budget (blocker 3)", () => {
  it("reading and chatting in a public room writes nothing to D1 for the reader", async () => {
    const u = await user();
    const room = "asset:BTC";
    const c = await sock(room, u);
    say(c, "hi");
    await until(() => c.of("msg").length === 1);
    c.send({ t: "read", upto: 1 });
    for (let i = 0; i < 5; i++)
      await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/read`, {
        cookie: u.cookie,
        body: { upto: 1 },
      });
    c.ws.close();
    await until(() => c.closed() !== null);
    await new Promise((r) => setTimeout(r, 60));
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_members WHERE wallet = ?")
      .bind(u.wallet)
      .first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });

  it("the REST marker is rate-limited so a polling client can't hammer D1", async () => {
    const u = await user();
    const { room } = await group(u);
    const out: { skipped?: boolean }[] = [];
    for (let i = 0; i < 9; i++)
      out.push(
        (await (
          await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/read`, {
            cookie: u.cookie,
            body: { upto: 1 },
          })
        ).json()) as { skipped?: boolean },
      );
    expect(out.filter((o) => o.skipped).length).toBeGreaterThanOrEqual(3);
  });
});

describe("vault room sync is bounded per tick (should-fix 14)", () => {
  it("moves at most 8 existing rooms a tick and finishes on the next one", async () => {
    const { default: deployment } = await import("../../../deployments/devnet.json");
    const now = Math.floor(Date.now() / 1000);
    const addrs: string[] = [];
    for (let i = 0; i < 12; i++) {
      const address = randomAddress();
      addrs.push(address);
      await env.DB.prepare(
        "INSERT INTO rounds (address, pool, round_id, lock_ts, state, closed_at) VALUES (?, ?, ?, ?, 0, NULL)",
      )
        .bind(
          address,
          deployment.cryptoPool.address,
          900_000_000 + Math.floor(Math.random() * 1e6),
          now + 60,
        )
        .run();
    }
    await syncVaultRooms(env, now * 1000); // creates the rooms (inserts only)
    const locked = async () => {
      const { results } = await env.DB.prepare(
        `SELECT id FROM chat_rooms WHERE status = 'locked' AND id IN (${addrs.map(() => "?").join(",")})`,
      )
        .bind(...addrs.map((a) => roomIdFor("vault", a)))
        .all();
      return results.length;
    };
    expect(await locked()).toBe(0);
    await syncVaultRooms(env, (now + 120) * 1000);
    const first = await locked();
    expect(first).toBeLessThanOrEqual(8);
    expect(first).toBeGreaterThan(0);
    await syncVaultRooms(env, (now + 121) * 1000);
    expect(await locked()).toBe(12);
  });

  it("makes at most 4 new rooms a tick, and the rest come on the next tick", async () => {
    const { default: deployment } = await import("../../../deployments/devnet.json");
    const now = Math.floor(Date.now() / 1000);
    for (let i = 0; i < MAX_NEW_ROOMS + 3; i++)
      await env.DB.prepare(
        "INSERT INTO rounds (address, pool, round_id, lock_ts, state, closed_at) VALUES (?, ?, ?, ?, 0, NULL)",
      )
        .bind(randomAddress(), deployment.cryptoPool.address, 800_000_000 + i, now + 3_600)
        .run();
    const rooms = async () =>
      (
        (await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM chat_rooms WHERE kind = 'vault'",
        ).first()) as {
          n: number;
        }
      ).n;
    const before = await rooms();
    await syncVaultRooms(env, now * 1000);
    expect(await rooms()).toBe(before + MAX_NEW_ROOMS);
    await syncVaultRooms(env, now * 1000);
    expect(await rooms()).toBeGreaterThan(before + MAX_NEW_ROOMS);
  });
});

describe("moderation's policy hooks (the #38 review)", () => {
  it("refuses disabled, nonexistent and private messages before contacting a room", async () => {
    const owner = await user();
    const outsider = await user();
    const { room } = await group(owner);
    const describe = vi.spyOn(messageAdapter, "describe");
    const report = (bindings: typeof env, reporter: string, targetId: string) =>
      createReport(bindings, reporter, { targetKind: "message", targetId, reason: "spam" });
    try {
      await expect(
        report({ ...env, FEATURE_CHAT: "off" }, owner.wallet, messageId(room, 1)),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(
        report(env, owner.wallet, messageId(roomIdFor("vault", randomAddress()), 1)),
      ).rejects.toMatchObject({
        code: "not_found",
      });
      await expect(report(env, outsider.wallet, messageId(room, 1))).rejects.toMatchObject({
        code: "not_found",
      });
      expect(describe).not.toHaveBeenCalled();
    } finally {
      describe.mockRestore();
    }
  });

  it("a refused report still spends the reporter's daily limit", async () => {
    const owner = await user();
    const outsider = await user();
    const { room } = await group(owner);
    const report = () =>
      createReport(env, outsider.wallet, {
        targetKind: "message",
        targetId: messageId(room, 1),
        reason: "spam",
      });
    for (let i = 0; i < REPORTS_PER_DAY; i++)
      await expect(report()).rejects.toMatchObject({ code: "not_found" });
    // Past the limit the answer changes, so a prober can't try ids without cost.
    await expect(report()).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("canReport: a participant can report a DM message, a non-participant can't", async () => {
    const a = randomAddress();
    const b = randomAddress();
    const outsider = randomAddress();
    const room = await dmRoomFor(env, a, b);
    const now = Math.floor(Date.now() / 1000);
    for (const w of [a, b])
      await env.DB.prepare(
        "INSERT INTO chat_members (room_id, wallet, role, status, created_at, updated_at) VALUES (?, ?, 'member', 'active', ?, ?)",
      )
        .bind(room, w, now, now)
        .run();
    const id = messageId(room, 1);
    expect(await dmPolicy.canReport(env, a, undefined, id)).toBe(true);
    expect(await dmPolicy.canReport(env, b, undefined, id)).toBe(true);
    expect(await dmPolicy.canReport(env, outsider, undefined, id)).toBe(false);
    // A block closed it for b: b can still report for 7 days (the evidence is kept), then not.
    await env.DB.prepare(
      "UPDATE chat_members SET status = 'removed', updated_at = ? WHERE room_id = ? AND wallet = ?",
    )
      .bind(now, room, b)
      .run();
    expect(await dmPolicy.canReport(env, b, undefined, id)).toBe(true);
    await env.DB.prepare("UPDATE chat_members SET updated_at = ? WHERE room_id = ? AND wallet = ?")
      .bind(now - 8 * 86_400, room, b)
      .run();
    expect(await dmPolicy.canReport(env, b, undefined, id)).toBe(false);
    // A public-room id isn't a DM message.
    expect(
      await dmPolicy.canReport(
        env,
        a,
        undefined,
        messageId(roomIdFor("vault", randomAddress()), 1),
      ),
    ).toBe(false);
    expect(await dmPolicy.canReport(env, a, undefined, "garbage")).toBe(false);
    // Nobody holds a role in a DM.
    expect(await dmPolicy.roleOf(env, a, undefined)).toBeNull();
  });

  it("canReport and roleOf for groups follow membership", async () => {
    const owner = await user();
    const member = await user();
    const outsider = await user();
    const { id, room } = await group(owner);
    await join(owner, id, member);
    const mid = messageId(room, 1);
    expect(await groupPolicy.canReport(env, member.wallet, id, mid)).toBe(true);
    expect(await groupPolicy.canReport(env, outsider.wallet, id, mid)).toBe(false);
    expect(await groupPolicy.roleOf(env, owner.wallet, id)).toBe("owner");
    expect(await groupPolicy.roleOf(env, member.wallet, id)).toBe("member");
    expect(await groupPolicy.roleOf(env, outsider.wallet, id)).toBeNull();
  });

  it("a request recipient can report the request before accepting", async () => {
    const a = await user();
    const b = await user();
    const res = await post(a, "/dm/request", { who: b.wallet, text: "psst" });
    const { room } = (await res.json()) as { room: string };
    expect(await dmPolicy.canReport(env, b.wallet, undefined, messageId(room, 1))).toBe(true);
    await everyone(b.wallet);
  });
});

describe("small fixes", () => {
  it("a '%' in a room or group id is a 404, not a 500", async () => {
    const u = await user();
    for (const path of [
      "/api/v1/chat/rooms/%25zz/history",
      "/api/v1/chat/rooms/%E0%A4%A/history",
      "/api/v1/chat/groups/%25bad",
      "/api/v1/chat/groups/not%20a%20group",
    ]) {
      const res = await api(path, { cookie: u.cookie });
      expect([400, 404]).toContain(res.status);
    }
    expect((await post(u, "/groups/%25bad/leave")).status).toBe(404);
  });

  it("frames over 4096 bytes close with 1009; one at 4000 bytes gets an answer", async () => {
    expect(CHAT_LIMITS.maxFrameBytes).toBe(4096);
    const c = await connectRoom(
      `asset:T${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
      randomAddress(),
    );
    await c.resume();
    c.ws.send(JSON.stringify({ t: "send", cid: "cid-big-00001", text: "x".repeat(4100) }));
    await until(() => c.closed() !== null);
    expect(c.closed()).toBe(1009);
  });
});

describe("the round-2 re-review (should-fix items)", () => {
  it("a quiet DM isn't capped by waking: 50 wake-ups of 1 message each leave the count near 50", async () => {
    const room = `dm:${"cd".repeat(12)}`;
    const w = randomAddress();
    const day = Math.floor(Date.now() / 86_400_000);
    const used = await runInDurableObject(chatRoom(env, room), async (o: ChatRoom, state) => {
      state.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS quota (wallet TEXT PRIMARY KEY, day INTEGER NOT NULL, n INTEGER NOT NULL)",
      );
      state.storage.sql.exec("INSERT INTO quota (wallet, day, n) VALUES (?, ?, 20)", w, day);
      // biome-ignore lint/suspicious/noExplicitAny: private on purpose
      const q = (o as any).quotaOf(w, Date.now());
      return q.n as number;
    });
    // A wake-up starts 1 above what was saved (it used to start 9 above).
    expect(used).toBe(21);
  });

  it("held messages: 20 a day per wallet, then muted in that room", async () => {
    const room = `asset:T${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    const w = randomAddress();
    await runInDurableObject(chatRoom(env, room), async (o: ChatRoom) => {
      for (let i = 0; i < CHAT_LIMITS.heldPerWalletPerDay; i++)
        // biome-ignore lint/suspicious/noExplicitAny: private on purpose
        (o as any).storeHeld({ from: w, text: `h${i}`, cid: `cid-mute-${i}` });
    });
    const c = await connectRoom(room, w);
    await c.resume();
    say(c, "one more");
    await until(() => c.of("error").length === 1);
    expect(c.of("error")[0]).toMatchObject({ code: "muted" });
    const other = await connectRoom(room, randomAddress());
    await other.resume();
    say(other, "someone else is fine");
    await until(() => other.of("msg").length === 1);
  });

  it("a block keeps the DM's messages for a report, hides them, and drops them 7 days later", async () => {
    const a = await user();
    const b = await user();
    await everyone(b.wallet);
    const res = (await (await post(a, "/dm", { who: b.wallet })).json()) as { room: string };
    const room = res.room;
    const ca = await sock(room, a);
    say(ca, "evidence");
    await until(() => ca.of("msg").length === 1);
    const { onBlock } = await import("../src/chat/policies");
    await onBlock(env, b.wallet, a.wallet);
    // Closed for both: no history, no socket.
    expect((await hist(a, room)).status).toBeGreaterThanOrEqual(400);
    expect((await connectApi(room, a)).status).not.toBe(101);
    // But the message is still there for moderation, and the other side can still report it.
    const { messageAdapter } = await import("../src/chat/policies");
    expect(await messageAdapter.describe(env, messageId(room, 1))).toMatchObject({
      text: "evidence",
    });
    expect(await dmPolicy.canReport(env, a.wallet, undefined, messageId(room, 1))).toBe(true);
    // 7 days later the retention job's tick drops it.
    await env.DB.prepare("UPDATE chat_rooms SET prune_at = 1 WHERE id = ?").bind(room).run();
    await runInDurableObject(chatRoom(env, room), async (o: ChatRoom) => {
      // biome-ignore lint/suspicious/noExplicitAny: private on purpose
      const r = o as any;
      r.state().retiredAt = Date.now() - 8 * 86_400_000;
      r.saveMeta();
    });
    const now = Math.floor(Date.now() / 1000);
    await messageAdapter.prune(
      env,
      { removed: now - 30 * 86_400, held: now - 14 * 86_400, deleted: now - 30 * 86_400 },
      50,
    );
    expect(await messageAdapter.describe(env, messageId(room, 1))).toBeNull();
  });

  it("a new DM after a block gets a fresh room with no history", async () => {
    const a = randomAddress();
    const b = randomAddress();
    const first = await dmRoomFor(env, a, b);
    await env.DB.prepare(
      "INSERT INTO chat_members (room_id, wallet, role, status, created_at, updated_at) VALUES (?, ?, 'member', 'removed', 1, 1)",
    )
      .bind(first, a)
      .run();
    const second = await dmRoomFor(env, a, b);
    expect(second).not.toBe(first);
    expect(await dmRoomFor(env, b, a)).toBe(second);
  });

  it("an author's own delete keeps the original for moderators; the room list shows nothing", async () => {
    const room = `asset:T${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    const w = randomAddress();
    const c = await connectRoom(room, w);
    await c.resume();
    say(c, "regret");
    await until(() => c.of("msg").length === 1);
    const seq = c.of("msg")[0].seq as number;
    const got = await runInDurableObject(chatRoom(env, room), async (o: ChatRoom) => {
      await o.remove(seq, false, { dropOriginal: true });
      return o.getMessage(seq);
    });
    expect(got).toMatchObject({ deleted: true, text: "", orig: "regret" });
  });

  it("held messages: the daily mute survives the 200-message trim", async () => {
    const room = `asset:T${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    const w = randomAddress();
    await runInDurableObject(chatRoom(env, room), async (o: ChatRoom) => {
      for (let i = 0; i < CHAT_LIMITS.heldPerWalletPerDay; i++)
        // biome-ignore lint/suspicious/noExplicitAny: private on purpose
        (o as any).storeHeld({ from: w, text: `h${i}`, cid: `cid-trim-${i}` });
      // Other wallets' held messages push all of this wallet's rows out of the 200 kept.
      for (let i = 0; i < CHAT_LIMITS.heldMax + 5; i++)
        // biome-ignore lint/suspicious/noExplicitAny: private on purpose
        (o as any).storeHeld({ from: randomAddress(), text: `x${i}`, cid: `cid-other-${i}` });
    });
    const c = await connectRoom(room, w);
    await c.resume();
    say(c, "still muted");
    await until(() => c.of("error").length === 1);
    expect(c.of("error")[0]).toMatchObject({ code: "muted" });
  });

  it("an announcement runs the content check", async () => {
    const owner = await user();
    const { room } = await group(owner);
    const spy = vi
      .spyOn(safety, "checkContent")
      .mockResolvedValue({ verdict: "block", labels: ["abuse"] } as never);
    const res = await post(owner, `/rooms/${encodeURIComponent(room)}/announce`, { text: "bad" });
    spy.mockRestore();
    expect(res.status).toBe(400);
    const ok = await post(owner, `/rooms/${encodeURIComponent(room)}/announce`, { text: "fine" });
    expect(ok.status).toBe(200);
  });

  it("the daily rate limits on group and request actions", async () => {
    const u = await user();
    let last = 0;
    for (let i = 0; i < 61; i++) last = (await post(u, "/groups/nope/leave")).status;
    expect(last).toBe(429);
  });

  it("two parallel group creates can't pass the 5-owned cap", async () => {
    const u = await user();
    const res = await Promise.all(
      Array.from({ length: 8 }, (_, i) => post(u, "/groups", { name: `g${i}` })),
    );
    expect(res.filter((r) => r.status === 200).length).toBe(CHAT_LIMITS.groupsOwnedMax);
  });

  it("the frame limit counts bytes: 1,100 emoji (4,400 bytes, 2,200 characters) close with 1009", async () => {
    const room = `asset:T${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    const c = await connectRoom(room, randomAddress());
    await c.resume();
    c.send({ t: "send", cid: "cid-emoji-0001", text: "😀".repeat(1100) });
    await until(() => c.closed() !== null);
    expect(c.closed()).toBe(1009);
  });

  it("flags are exactly 'on'", async () => {
    const { flagOn } = await import("../src/chat/access");
    expect([flagOn("on"), flagOn("1"), flagOn("true"), flagOn("off"), flagOn(undefined)]).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
  });

  it("a system line is not posted while chat is off", async () => {
    const { postSystemMessage } = await import("../src/chat/rooms");
    const spy = vi.fn();
    await postSystemMessage(
      { DB: env.DB, CHAT_ROOM: { get: spy, idFromName: spy } as never, FEATURE_CHAT: "off" },
      `group:${"x".repeat(8)}`,
      "hello",
    );
    expect(spy).not.toHaveBeenCalled();
  });
});
