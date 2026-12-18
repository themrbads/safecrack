// Spectator mode (workstream: spectator-events, ADR 0025): the public snapshot and the reactions.
import {
  createExecutionContext,
  env,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { roomIdFor } from "@safecrack/shared/chat";
import { beforeEach, describe, expect, it } from "vitest";
import { chatRoom } from "../src/chat/access";
import type { Env } from "../src/lib/env";
import worker from "../src/index";
import type { ChatRoom } from "../src/realtime/chat-room";
import {
  buildSnapshot,
  cachedSnapshot,
  resetSnapshotCache,
  shapeRound,
} from "../src/spectate/snapshot";
import { connectRoom, until } from "./chat-helpers";
import { BASE, randomAddress } from "./helpers";
import { insertPool, insertRounds, POOL, resetAll, type SeedRound, T0 } from "./insights-helpers";

const NOW = (T0 + 3_000_000) * 1000; // a time long after every seeded round

function round(
  roundId: number,
  state: number,
  owners: string[],
  picks: number[],
  result: number | null = null,
): SeedRound {
  return {
    address: randomAddress(),
    roundId,
    lockTs: T0 + roundId * 900,
    state,
    result,
    tickets: owners.map((owner, i) => ({
      address: randomAddress(),
      owner,
      picks: picks[i % picks.length] as number,
      entryAt: T0 + roundId * 900 - 100,
    })),
  };
}

const get = async (target: string, overrides: Partial<Env> = {}) => {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${BASE}/api/v1/spectate/${target}`) as Parameters<typeof worker.fetch>[0],
    { ...env, ...overrides } as Env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
};

beforeEach(async () => {
  await resetAll();
  await insertPool();
  resetSnapshotCache();
});

describe("spectate snapshot", () => {
  it("shows no crowd lean under 10 tickets, whoever is in", async () => {
    const wallets = Array.from({ length: 5 }, () => randomAddress());
    const r = round(1, 0, [...wallets, ...wallets.slice(0, 4)], [0b11111]); // 9 tickets, 5 players
    await insertRounds([r]);
    const res = await get(r.address);
    expect(res.status).toBe(200);
    const snap = (await res.json()) as Awaited<ReturnType<typeof buildSnapshot>>;
    expect(snap?.round.tickets).toBe(9);
    expect(snap?.round.players).toBe(5);
    expect(snap?.round.leanShown).toBe(false);
    expect(snap?.round.legs.every((l) => l.yesPct === null)).toBe(true);
  });

  it("shows no lean when 10 tickets come from fewer than 3 players", async () => {
    const a = randomAddress();
    const b = randomAddress();
    const r = round(2, 0, [...Array(8).fill(a), b, b], [0b00001]);
    await insertRounds([r]);
    const snap = await buildSnapshot(env, r.address, NOW);
    expect(snap?.round.tickets).toBe(10);
    expect(snap?.round.players).toBe(2);
    expect(snap?.round.leanShown).toBe(false);
  });

  it("shows the share of YES per call once 10 tickets and 3 players are in", async () => {
    const w = Array.from({ length: 4 }, () => randomAddress());
    const owners = Array.from({ length: 12 }, (_, i) => w[i % 4] as string);
    // 9 tickets yes on call 0 only, 3 tickets no on everything.
    const picks = [...Array(9).fill(0b00001), ...Array(3).fill(0)];
    const r = round(3, 0, owners, picks);
    await insertRounds([r]);
    const snap = await buildSnapshot(env, r.address, NOW);
    expect(snap?.round.leanShown).toBe(true);
    expect(snap?.round.legs[0]?.yesPct).toBe(75);
    expect(snap?.round.legs[1]?.yesPct).toBe(0);
  });

  it("carries only numbers: no wallet and no player list anywhere in the answer", async () => {
    const w = Array.from({ length: 12 }, () => randomAddress());
    const r = round(4, 0, w, [0b10101]);
    await insertRounds([r]);
    await env.DB.prepare(
      `INSERT OR REPLACE INTO profiles (wallet, wallet_visibility, profile_visibility, created_at, updated_at)
       VALUES (?, 'hidden', 'public', 1, 1)`,
    )
      .bind(w[0])
      .run();
    const text = await (await get(r.address)).text();
    for (const wallet of w) expect(text).not.toContain(wallet);
    const snap = JSON.parse(text);
    expect(snap.round.players).toBe(12); // the hidden player counts in the number
  });

  it("answers for a pool address with its newest open round, else the last settled one", async () => {
    const w = [randomAddress(), randomAddress(), randomAddress()];
    const settled = round(5, 1, w, [1], 1);
    const open = round(6, 0, w, [1]);
    await insertRounds([settled, open]);
    const snap = await buildSnapshot(env, POOL, NOW);
    expect(snap?.target.kind).toBe("pool");
    expect(snap?.round.address).toBe(open.address);
    expect(snap?.chatRoom).toBe(`vault:${open.address}`);
    expect(snap?.recent.map((r) => r.address)).toEqual([settled.address]);
    await env.DB.prepare(
      "UPDATE rounds SET state = 1, has_result = 1, result_mask = 0 WHERE address = ?",
    )
      .bind(open.address)
      .run();
    resetSnapshotCache();
    const later = await buildSnapshot(env, POOL, NOW);
    expect(later?.round.status).toBe("settled");
  });

  it("reveals each call's verdict once a round is settled", async () => {
    const w = Array.from({ length: 12 }, () => randomAddress());
    const r = round(7, 1, w, [0b00101], 0b00101);
    await insertRounds([r]);
    const snap = await buildSnapshot(env, r.address, NOW);
    expect(snap?.round.status).toBe("settled");
    expect(snap?.round.resultMask).toBe(0b00101);
    expect(snap?.round.legs.map((l) => l.result)).toEqual([true, false, true, false, false]);
  });

  it("is one cached answer per 30 s however many viewers ask", async () => {
    const w = Array.from({ length: 4 }, () => randomAddress());
    const r = round(8, 0, w, [1]);
    await insertRounds([r]);
    const first = await cachedSnapshot(env, r.address, NOW);
    await env.DB.prepare("DELETE FROM tickets WHERE round = ?").bind(r.address).run();
    const again = await cachedSnapshot(env, r.address, NOW + 29_000);
    expect(again).toBe(first); // served from the isolate's memory, no D1 read
    expect(again?.round.players).toBe(4);
    const later = await cachedSnapshot(env, r.address, NOW + 31_000);
    expect(later?.round.players).toBe(0);
  });

  it("works with no session and answers 404 for an unknown or malformed target", async () => {
    expect((await get(randomAddress())).status).toBe(404);
    expect((await get("not-an-address")).status).toBe(404);
    expect((await get("0")).status).toBe(404);
  });

  it("answers 404 while FEATURE_SPECTATOR is off", async () => {
    const r = round(9, 0, [randomAddress()], [1]);
    await insertRounds([r]);
    expect((await get(r.address, { FEATURE_SPECTATOR: "off" })).status).toBe(404);
    expect((await get(r.address, { FEATURE_SPECTATOR: undefined })).status).toBe(404);
  });
});

describe("shapeRound", () => {
  const base = {
    address: "a",
    pool: "p",
    round_id: 1,
    lock_ts: 1000,
    end_ts: 1900,
    state: 0,
    has_result: 0,
    result_mask: null,
    pot: null,
    winners: null,
    share: null,
    tickets: 3,
    pick_counts: JSON.stringify(new Array(32).fill(0)),
  };
  it("is open before the lock and locked after it", () => {
    expect(shapeRound(base, null, 3, 999).status).toBe("open");
    expect(shapeRound(base, null, 3, 1000).status).toBe("locked");
  });
  it("live pot is carry plus stakes; settled pot is the final one", () => {
    const pool = { stake: 5_000_000, carry: 20_000_000, legs: "[]" };
    expect(shapeRound(base, pool, 3, 0).pot).toBe("35000000");
    expect(
      shapeRound({ ...base, state: 1, pot: 99, has_result: 1, result_mask: 0 }, pool, 3, 0).pot,
    ).toBe("99");
  });
  it("tolerates a broken pick_counts column", () => {
    expect(() => shapeRound({ ...base, pick_counts: "nope" }, null, 3, 0)).not.toThrow();
  });
});

describe("reactions", () => {
  const room = () => roomIdFor("vault", randomAddress());

  async function fire(id: string): Promise<void> {
    await runInDurableObject(chatRoom(env, id), async (o: ChatRoom) => {
      // The window closes: pull its end into the past and run the alarm.
      (o as unknown as { reactionAt: number }).reactionAt = Date.now() - 1;
      await o.alarm();
    });
  }

  it("counts a signed-in reaction and sends one aggregated frame to everyone, signed out too", async () => {
    const id = room();
    const a = randomAddress();
    const fan = await connectRoom(id, a);
    const lurker = await connectRoom(id, null);
    await fan.resume();
    await lurker.resume();
    fan.send({ t: "react", emoji: "🔥" });
    await new Promise((r) => setTimeout(r, 20));
    expect(lurker.of("reactions")).toHaveLength(0); // nothing until the window closes
    await fire(id);
    await until(() => lurker.of("reactions").length === 1);
    expect(lurker.of("reactions")[0]).toEqual({ t: "reactions", counts: { "🔥": 1 } });
    expect(fan.of("reactions")).toHaveLength(1);
  });

  it("drops a second reaction within a second from the same socket (no strike)", async () => {
    const id = room();
    const fan = await connectRoom(id, randomAddress());
    await fan.resume();
    for (let i = 0; i < 5; i++) fan.send({ t: "react", emoji: "🎯" });
    await new Promise((r) => setTimeout(r, 30));
    await fire(id);
    await until(() => fan.of("reactions").length === 1);
    expect(fan.of("reactions")[0]?.counts).toEqual({ "🎯": 1 });
    expect(fan.closed()).toBeNull();
    expect(fan.of("error")).toHaveLength(0);
  });

  it("adds many sockets' reactions into one frame", async () => {
    const id = room();
    const fans = await Promise.all(
      Array.from({ length: 4 }, () => connectRoom(id, randomAddress())),
    );
    for (const f of fans) await f.resume();
    for (const [i, f] of fans.entries()) f.send({ t: "react", emoji: i < 3 ? "🔥" : "😱" });
    // Wait for the room to have counted all four (a loaded machine delivers frames slowly).
    const counted = async () =>
      runInDurableObject(chatRoom(env, id), async (o: ChatRoom) =>
        [...(o as unknown as { reactions: Map<string, number> }).reactions.values()].reduce(
          (a, n) => a + n,
          0,
        ),
      );
    for (let i = 0; i < 100 && (await counted()) < 4; i++)
      await new Promise((r) => setTimeout(r, 50));
    await fire(id);
    await until(() => (fans[0] as { of: (t: string) => unknown[] }).of("reactions").length === 1);
    expect(
      (fans[0] as { of: (t: string) => { counts: unknown }[] }).of("reactions")[0]?.counts,
    ).toEqual({ "🔥": 3, "😱": 1 });
  });

  it("ignores a signed-out viewer, a made-up emoji and a non-spectator room", async () => {
    const id = room();
    const lurker = await connectRoom(id, null);
    const fan = await connectRoom(id, randomAddress());
    await lurker.resume();
    await fan.resume();
    lurker.send({ t: "react", emoji: "🔥" });
    fan.send({ t: "react", emoji: "💩" });
    fan.send({ t: "react", emoji: "<b>" });
    const other = await connectRoom(roomIdFor("global"), randomAddress());
    await other.resume();
    other.send({ t: "react", emoji: "🔥" });
    await new Promise((r) => setTimeout(r, 40));
    await fire(id);
    await new Promise((r) => setTimeout(r, 40));
    expect(fan.of("reactions")).toHaveLength(0);
    const pending = await runInDurableObject(
      chatRoom(env, id),
      (o) => (o as unknown as { reactions: Map<string, number> }).reactions.size,
    );
    expect(pending).toBe(0);
    const g = await runInDurableObject(
      chatRoom(env, roomIdFor("global")),
      (o) => (o as unknown as { reactions: Map<string, number> }).reactions.size,
    );
    expect(g).toBe(0);
  });

  it("is ignored while FEATURE_SPECTATOR is off", async () => {
    const id = room();
    const fan = await connectRoom(id, randomAddress());
    await fan.resume();
    await runInDurableObject(chatRoom(env, id), (o) => {
      (o as unknown as { env: Env }).env = { ...env, FEATURE_SPECTATOR: "off" } as Env;
    });
    fan.send({ t: "react", emoji: "🔥" });
    await new Promise((r) => setTimeout(r, 40));
    const size = await runInDurableObject(
      chatRoom(env, id),
      (o) => (o as unknown as { reactions: Map<string, number> }).reactions.size,
    );
    expect(size).toBe(0);
  });

  it("never stores a reaction: the room's SQL tables hold none", async () => {
    const id = room();
    const fan = await connectRoom(id, randomAddress());
    await fan.resume();
    fan.send({ t: "react", emoji: "🔥" });
    await new Promise((r) => setTimeout(r, 40));
    await fire(id);
    const tables = await runInDurableObject(chatRoom(env, id), (_o, state) =>
      state.storage.sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .toArray()
        .map((r) => r.name),
    );
    expect(tables.some((t) => /react/i.test(t))).toBe(false);
  });
});
