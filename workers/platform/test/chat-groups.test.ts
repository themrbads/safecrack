import { env } from "cloudflare:workers";
import { CHAT_LIMITS, roomIdFor } from "@safecrack/shared/chat";
import { describe, expect, it, vi } from "vitest";
import { notifier } from "../src/chat/deps";
import { memberKey } from "../src/chat/ids";
import { api } from "./helpers";
import { connectApi, say, until, user, wrap, type User } from "./chat-helpers";

const post = (u: User, path: string, body: unknown = {}) =>
  api(`/api/v1/chat${path}`, { cookie: u.cookie, body });
let ip = 40;
const sock = async (room: string, u: User) => {
  const res = await connectApi(room, u, { "cf-connecting-ip": `203.0.115.${++ip % 250}` });
  expect(res.status).toBe(101);
  const c = wrap(res.webSocket as WebSocket);
  await c.resume();
  return c;
};
async function group(owner: User, name = "Sol Squad") {
  const res = await post(owner, "/groups", { name });
  expect(res.status).toBe(200);
  const { group: g, room } = (await res.json()) as { group: { id: string }; room: string };
  return { id: g.id, room };
}
async function join(owner: User, id: string, who: User) {
  expect((await post(owner, `/groups/${id}/invite`, { who: who.wallet })).status).toBe(200);
  expect((await post(who, `/groups/${id}/accept`)).status).toBe(200);
}

describe("groups", () => {
  it("create, invite, accept, chat; non-members get 404 for the room and the group", async () => {
    const owner = await user();
    const friend = await user();
    const outsider = await user();
    const { id, room } = await group(owner);
    expect(room).toBe(roomIdFor("group", id));
    const notify = vi.spyOn(notifier, "notify").mockResolvedValue();
    expect((await post(owner, `/groups/${id}/invite`, { who: friend.wallet })).status).toBe(200);
    expect(notify.mock.calls[0]?.[1]).toMatchObject({ kind: "group_invite", to: friend.wallet });
    notify.mockRestore();
    // An invitee can open the invite card but sees no members or messages yet.
    const card = (await (
      await api(`/api/v1/chat/groups/${id}`, { cookie: friend.cookie })
    ).json()) as { me: { status: string }; members: unknown[] };
    expect(card.me.status).toBe("invited");
    expect(card.members).toEqual([]);
    expect((await api(`/api/v1/chat/groups/${id}`, { cookie: outsider.cookie })).status).toBe(404);
    expect(
      (
        await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/history`, {
          cookie: outsider.cookie,
        })
      ).status,
    ).toBe(404);
    expect((await post(friend, `/groups/${id}/accept`)).status).toBe(200);
    const co = await sock(room, owner);
    const cf = await sock(room, friend);
    say(cf, "hi team");
    await until(() => co.of("msg").some((m) => m.text === "hi team"));
    // The join line is in the room's history.
    const hist = (await (
      await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/history`, { cookie: owner.cookie })
    ).json()) as { messages: { from: string; text: string }[] };
    expect(hist.messages.some((m) => m.from === "system" && m.text.endsWith("joined"))).toBe(true);
  });

  it("owns at most 5 groups, and a group holds at most 50", async () => {
    const owner = await user();
    for (let i = 0; i < CHAT_LIMITS.groupsOwnedMax; i++) await group(owner, `g${i}`);
    expect((await post(owner, "/groups", { name: "one too many" })).status).toBe(409);
    const o2 = await user();
    const { id } = await group(o2);
    await env.DB.prepare("UPDATE chat_groups SET member_count = ? WHERE id = ?")
      .bind(CHAT_LIMITS.groupMembersMax, id)
      .run();
    const late = await user();
    expect((await post(o2, `/groups/${id}/invite`, { who: late.wallet })).status).toBe(409);
  });

  it("invites: only admins invite, no repeats, 20 a day, refused for a blocked pair", async () => {
    const owner = await user();
    const member = await user();
    const { id } = await group(owner);
    await join(owner, id, member);
    const target = await user();
    expect((await post(member, `/groups/${id}/invite`, { who: target.wallet })).status).toBe(403);
    expect((await post(owner, `/groups/${id}/invite`, { who: target.wallet })).status).toBe(200);
    expect((await post(owner, `/groups/${id}/invite`, { who: target.wallet })).status).toBe(200); // idempotent
    expect((await post(owner, `/groups/${id}/invite`, { who: member.wallet })).status).toBe(409);
    const { safety } = await import("../src/chat/deps");
    const spy = vi
      .spyOn(safety, "canInteract")
      .mockResolvedValueOnce({ ok: false, reason: "blocked" });
    expect((await post(owner, `/groups/${id}/invite`, { who: (await user()).wallet })).status).toBe(
      404,
    );
    spy.mockRestore();
    // Daily cap
    await env.DB.prepare(
      `INSERT INTO chat_members (room_id, wallet, status, invited_by, created_at, updated_at)
       SELECT ?1, 'fake' || value, 'invited', ?2, ?3, ?3 FROM generate_series(1, ?4)`,
    )
      .bind(
        roomIdFor("group", id),
        owner.wallet,
        Math.floor(Date.now() / 1000),
        CHAT_LIMITS.invitesPerDay,
      )
      .run()
      .catch(async () => {
        for (let i = 0; i < CHAT_LIMITS.invitesPerDay; i++)
          await env.DB.prepare(
            "INSERT INTO chat_members (room_id, wallet, status, invited_by, created_at, updated_at) VALUES (?, ?, 'invited', ?, ?, ?)",
          )
            .bind(
              roomIdFor("group", id),
              `fake${i}`,
              owner.wallet,
              Math.floor(Date.now() / 1000),
              1,
            )
            .run();
      });
    expect((await post(owner, `/groups/${id}/invite`, { who: (await user()).wallet })).status).toBe(
      409,
    );
  });

  it("kick closes the member's socket and writes a system line; admins can't kick admins", async () => {
    const owner = await user();
    const admin = await user();
    const admin2 = await user();
    const member = await user();
    const { id, room } = await group(owner);
    for (const u of [admin, admin2, member]) await join(owner, id, u);
    expect(
      (
        await post(owner, `/groups/${id}/members/${await memberKey(env, id, admin.wallet)}/role`, {
          role: "admin",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post(owner, `/groups/${id}/members/${await memberKey(env, id, admin2.wallet)}/role`, {
          role: "admin",
        })
      ).status,
    ).toBe(200);
    const cm = await sock(room, member);
    expect(
      (await post(admin, `/groups/${id}/members/${await memberKey(env, id, admin2.wallet)}/remove`))
        .status,
    ).toBe(403);
    expect(
      (await post(member, `/groups/${id}/members/${await memberKey(env, id, admin.wallet)}/remove`))
        .status,
    ).toBe(403);
    expect(
      (await post(admin, `/groups/${id}/members/${await memberKey(env, id, member.wallet)}/remove`))
        .status,
    ).toBe(200);
    await until(() => cm.closed() !== null);
    expect(cm.closed()).toBe(4003);
    expect(
      (
        await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/history`, {
          cookie: member.cookie,
        })
      ).status,
    ).toBe(404);
    const g = (await (await api(`/api/v1/chat/groups/${id}`, { cookie: owner.cookie })).json()) as {
      group: { member_count: number };
    };
    expect(g.group.member_count).toBe(3);
  });

  it("a transfer to someone who already owns the most groups is refused and changes nothing", async () => {
    const owner = await user();
    const full = await user();
    const { id } = await group(owner);
    await join(owner, id, full);
    for (let i = 0; i < CHAT_LIMITS.groupsOwnedMax; i++) await group(full, `own${i}`);
    expect(
      (await post(owner, `/groups/${id}/transfer/${await memberKey(env, id, full.wallet)}`)).status,
    ).toBe(409);
    const row = await env.DB.prepare("SELECT owner FROM chat_groups WHERE id = ?")
      .bind(id)
      .first<{ owner: string }>();
    expect(row?.owner).toBe(owner.wallet);
  });

  it("leave: the owner must transfer first; ownership transfer works; the last one out closes the group", async () => {
    const owner = await user();
    const next = await user();
    const { id, room } = await group(owner);
    await join(owner, id, next);
    expect((await post(owner, `/groups/${id}/leave`)).status).toBe(409);
    expect(
      (await post(next, `/groups/${id}/transfer/${await memberKey(env, id, next.wallet)}`)).status,
    ).toBe(403);
    expect(
      (await post(owner, `/groups/${id}/transfer/${await memberKey(env, id, next.wallet)}`)).status,
    ).toBe(200);
    expect((await post(owner, `/groups/${id}/leave`)).status).toBe(200);
    expect(
      (
        await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}/history`, {
          cookie: owner.cookie,
        })
      ).status,
    ).toBe(404);
    const g = (await (await api(`/api/v1/chat/groups/${id}`, { cookie: next.cookie })).json()) as {
      group: { member_count: number };
      me: { role: string };
    };
    expect(g.me.role).toBe("owner");
    expect(g.group.member_count).toBe(1);
    expect(JSON.stringify(g)).not.toContain(owner.wallet);
    expect((await post(next, `/groups/${id}/leave`)).status).toBe(200);
    expect((await api(`/api/v1/chat/groups/${id}`, { cookie: next.cookie })).status).toBe(404);
  });

  it("decline an invite; a declined wallet can be invited again; announcements pin for members", async () => {
    const owner = await user();
    const friend = await user();
    const { id, room } = await group(owner);
    await post(owner, `/groups/${id}/invite`, { who: friend.wallet });
    expect((await post(friend, `/groups/${id}/decline`)).status).toBe(200);
    expect((await post(friend, `/groups/${id}/accept`)).status).toBe(404);
    expect((await post(owner, `/groups/${id}/invite`, { who: friend.wallet })).status).toBe(200);
    expect((await post(friend, `/groups/${id}/accept`)).status).toBe(200);
    expect(
      (
        await post(friend, `/rooms/${encodeURIComponent(room)}/announce`, {
          text: "hello",
          pinned: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await post(owner, `/rooms/${encodeURIComponent(room)}/announce`, {
          text: "Rules: be kind",
          pinned: true,
        })
      ).status,
    ).toBe(200);
    const info = (await (
      await api(`/api/v1/chat/rooms/${encodeURIComponent(room)}`, { cookie: friend.cookie })
    ).json()) as { room: { pinned_text: string }; can_write: boolean };
    expect(info.room.pinned_text).toBe("Rules: be kind");
    expect(info.can_write).toBe(true);
  });

  it("read receipts: members see each other's read marker, unless that member turned them off", async () => {
    const owner = await user();
    const friend = await user();
    const { id, room } = await group(owner);
    await join(owner, id, friend);
    const co = await sock(room, owner);
    const cf = await sock(room, friend);
    say(co, "read this");
    await until(() => cf.of("msg").some((m) => m.text === "read this"));
    const seq = cf.of("msg").find((m) => m.text === "read this").seq;
    cf.send({ t: "read", upto: seq });
    await until(() => co.of("read").length === 1);
    expect(co.of("read")[0]).toMatchObject({ who: friend.wallet, upto: seq });
    await api("/api/v1/chat/settings", {
      cookie: friend.cookie,
      method: "PUT",
      body: { read_receipts: false },
    });
    const cf2 = await sock(room, friend);
    expect(cf2.of("hello")[0].receipts).toBe(false);
    say(co, "again");
    await until(() => cf2.of("msg").some((m) => m.text === "again"));
    cf2.send({ t: "read", upto: seq + 1 });
    await new Promise((r) => setTimeout(r, 60));
    expect(co.of("read")).toHaveLength(1);
  });
});
