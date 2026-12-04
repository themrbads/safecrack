import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ensureRoom, postSystemMessage, roomIdFor } from "../src/chat/rooms";

type Row = {
  id: string;
  kind: string;
  ref: string | null;
  title: string | null;
  read_only: number;
  pinned_text: string | null;
  last_message_at: number | null;
};
const room = (id: string) =>
  env.DB.prepare("SELECT * FROM chat_rooms WHERE id = ?").bind(id).first<Row>();

describe("chat rooms contract", () => {
  it("ensureRoom creates once and keeps fields that weren't given", async () => {
    const id = await ensureRoom(env, {
      kind: "tournament",
      ref: "t1",
      title: "Cup",
      readOnly: true,
    });
    expect(id).toBe(roomIdFor("tournament", "t1"));
    expect(await ensureRoom(env, { kind: "tournament", ref: "t1" })).toBe(id);
    const r = await room(id);
    expect(r).toMatchObject({ kind: "tournament", ref: "t1", title: "Cup", read_only: 1 });
    await ensureRoom(env, { kind: "tournament", ref: "t1", readOnly: false });
    expect((await room(id))?.read_only).toBe(0);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_rooms WHERE id = ?")
      .bind(id)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("ensureRoom refuses a bad ref", async () => {
    await expect(ensureRoom(env, { kind: "vault", ref: "nope" })).rejects.toThrow();
  });

  it("postSystemMessage pins announcements and creates the room if needed", async () => {
    const id = roomIdFor("community", "sol");
    await postSystemMessage(env, id, "  Welcome to SOL  ", { pinned: true });
    let r = await room(id);
    expect(r?.pinned_text).toBe("Welcome to SOL");
    expect(r?.last_message_at).toBeGreaterThan(0);
    await postSystemMessage(env, id, "not pinned");
    r = await room(id);
    expect(r?.pinned_text).toBe("Welcome to SOL");
    await expect(postSystemMessage(env, "nope:1", "x")).rejects.toThrow();
  });
});
