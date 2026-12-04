import { env } from "cloudflare:workers";
import { roomIdFor } from "@safecrack/shared/chat";
import { describe, expect, it } from "vitest";
import deployment from "../../../deployments/devnet.json";
import { chatRoom } from "../src/chat/access";
import { postSystemMessage } from "../src/chat/rooms";
import { syncVaultRooms, vaultRoomState, type RoundRow } from "../src/chat/vault";
import { api } from "./helpers";
import { connectRoom, until } from "./chat-helpers";
import { randomAddress } from "./helpers";

const round = (p: Partial<RoundRow> = {}): RoundRow => ({
  address: randomAddress(),
  pool: deployment.cryptoPool.address,
  round_id: Math.floor(Math.random() * 1e9),
  lock_ts: 1_000,
  state: 0,
  closed_at: null,
  ...p,
});

describe("vaultRoomState (pure)", () => {
  it.each([
    ["before lock", { lock_ts: 2_000 }, 1_500, "open", false],
    ["at lock", { lock_ts: 1_000 }, 1_000, "locked", true],
    ["after lock, waiting", { lock_ts: 1_000 }, 5_000, "locked", true],
    ["just settled", { state: 1, closed_at: 5_000 }, 5_100, "open", false],
    ["just voided", { state: 2, closed_at: 5_000 }, 5_100, "open", false],
    ["10 minutes after settlement", { state: 1, closed_at: 5_000 }, 5_600, "closed", true],
  ] as const)("%s", (_n, patch, now, status, ro) => {
    expect(vaultRoomState(round(patch), now)).toMatchObject({ status, readOnly: ro });
  });
});

async function stored(id: string) {
  return env.DB.prepare("SELECT status, read_only, title FROM chat_rooms WHERE id = ?")
    .bind(id)
    .first<{ status: string; read_only: number; title: string }>();
}
async function putRound(r: RoundRow) {
  await env.DB.prepare(
    "INSERT INTO rounds (address, pool, round_id, lock_ts, state, closed_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(r.address, r.pool, r.round_id, r.lock_ts, r.state, r.closed_at)
    .run();
}

describe("vault room lifecycle job", () => {
  it("creates the room, locks it read-only, reopens after settlement and clears 10 minutes later", async () => {
    const now = Math.floor(Date.now() / 1000);
    const r = round({ lock_ts: now + 60 });
    const id = roomIdFor("vault", r.address);
    await putRound(r);
    await syncVaultRooms(env, now * 1000);
    expect(await stored(id)).toMatchObject({
      status: "open",
      read_only: 0,
      title: expect.stringMatching(/^Vault #/),
    });

    const c = await connectRoom(id, randomAddress());
    await c.resume();
    // Lock time passes.
    await syncVaultRooms(env, (now + 120) * 1000);
    expect(await stored(id)).toMatchObject({ status: "locked", read_only: 1 });
    await until(() => c.of("state").length === 1);
    expect(c.of("state")[0]).toMatchObject({ status: "locked", read_only: true });
    expect(c.of("msg").some((m) => m.from === "system")).toBe(true);
    // Players can't post while locked.
    c.send({ t: "send", cid: "cid-locked-1", text: "too late" });
    await until(() => c.of("error").length === 1);
    expect(c.of("error")[0].code).toBe("read_only");

    // Settled: open again for reactions.
    await env.DB.prepare("UPDATE rounds SET state = 1, closed_at = ? WHERE address = ?")
      .bind(now + 130, r.address)
      .run();
    await syncVaultRooms(env, (now + 140) * 1000);
    expect(await stored(id)).toMatchObject({ status: "open", read_only: 0 });
    await until(() => c.of("state").length === 2);
    c.send({ t: "send", cid: "cid-react-001", text: "gg" });
    await until(() => c.of("msg").some((m) => m.text === "gg"));

    // Ten minutes later it clears and closes.
    await syncVaultRooms(env, (now + 130 + 601) * 1000);
    expect(await stored(id)).toMatchObject({ status: "closed" });
    await until(() => c.closed() !== null);
    const rows = await env.DB.prepare("SELECT 1 FROM chat_rooms WHERE id = ? AND status = 'closed'")
      .bind(id)
      .first();
    expect(rows).toBeTruthy();
    expect((await api(`/api/v1/chat/rooms/${encodeURIComponent(id)}/history`)).status).toBe(404);
    // Running again changes nothing.
    expect(await syncVaultRooms(env, (now + 2000) * 1000)).toBe(0);
  });

  it("ignores pools that aren't live and does nothing with the flag off", async () => {
    const now = Math.floor(Date.now() / 1000);
    const stranger = round({ pool: randomAddress(), lock_ts: now + 60 });
    await putRound(stranger);
    await syncVaultRooms(env, now * 1000);
    expect(await stored(roomIdFor("vault", stranger.address))).toBeNull();
    const live = round({ lock_ts: now + 60 });
    await putRound(live);
    expect(await syncVaultRooms({ ...env, FEATURE_CHAT: "off" }, now * 1000)).toBe(0);
    expect(await stored(roomIdFor("vault", live.address))).toBeNull();
  });
});

describe("postSystemMessage through the room", () => {
  it("reaches open sockets, and pinned ones stay on top", async () => {
    const id = "asset:SOL";
    const c = await connectRoom(id, randomAddress());
    await c.resume();
    await postSystemMessage(env, id, "Market open", { pinned: true });
    await until(() => c.of("msg").length === 1);
    expect(c.of("msg")[0]).toMatchObject({ from: "system", text: "Market open", pinned: true });
    const late = await connectRoom(id, randomAddress());
    const [hello] = await late.resume();
    expect(hello.pinned).toMatchObject({ text: "Market open" });
    const row = await env.DB.prepare("SELECT pinned_text FROM chat_rooms WHERE id = ?")
      .bind(id)
      .first<{ pinned_text: string }>();
    expect(row?.pinned_text).toBe("Market open");
    await expect(postSystemMessage(env, "nope:1", "x")).rejects.toThrow();
    expect(chatRoom(env, id)).toBeTruthy();
  });
});
