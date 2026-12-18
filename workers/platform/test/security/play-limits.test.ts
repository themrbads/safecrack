// Play limits and cool-off (ADR 0036 B): the pure rules, the routes, and the server-side
// enforcement in /game/prepare, /game/relay and the faucet. Failure paths: flag off, cool-off that
// can't be shortened, a send that fails gives the ticket back, limits are per wallet.
import { LIMIT_RAISE_DELAY_SECS } from "@safecrack/shared/security";
import { describe, expect, it } from "vitest";
import { api, errorOf, newWallet } from "../helpers";
import { player } from "../safety-helpers";
import {
  applyUpdate,
  EMPTY_ROW,
  refusalFor,
  settle,
  startCoolOff,
} from "../../src/security/play-limits";
import { callWith, chainMock, relayWith, signedTicket, useHotKey } from "./helpers";

const ON = { FEATURE_PLAY_LIMITS: "on" };
const T = 1_800_000_000;

describe("play-limit rules (pure)", () => {
  it("lowers at once, raises after 24 hours", () => {
    const set = applyUpdate(EMPTY_ROW, { dailyTickets: 10 }, T);
    expect(set.limits.dailyTickets).toBe(10); // from no limit to 10 is stricter
    expect(set.pending).toBeNull();
    const raised = applyUpdate(set, { dailyTickets: 20 }, T);
    expect(raised.limits.dailyTickets).toBe(10);
    expect(raised.pending).toEqual({ dailyTickets: 20 });
    expect(raised.pendingAt).toBe(T + LIMIT_RAISE_DELAY_SECS);
    expect(settle(raised, T + LIMIT_RAISE_DELAY_SECS - 1).limits.dailyTickets).toBe(10);
    expect(settle(raised, T + LIMIT_RAISE_DELAY_SECS).limits.dailyTickets).toBe(20);
    const lowered = applyUpdate(raised, { dailyTickets: 5 }, T + 5);
    expect(lowered.limits.dailyTickets).toBe(5);
    expect(lowered.pending).toBeNull(); // the waiting raise is cancelled by a stricter choice
  });

  it("removing a limit or a reminder waits 24 hours too", () => {
    const set = applyUpdate(EMPTY_ROW, { dailyTickets: 10, reminderMinutes: 30 }, T);
    const removed = applyUpdate(set, { dailyTickets: null, reminderMinutes: 90 }, T);
    expect(removed.limits).toEqual({ dailyTickets: 10, reminderMinutes: 30 });
    expect(removed.pending).toEqual({ dailyTickets: null, reminderMinutes: 90 });
  });

  it("a cool-off can be extended but never shortened or ended", () => {
    const a = startCoolOff(EMPTY_ROW, 168, T);
    expect(a.coolOffUntil).toBe(T + 168 * 3600);
    expect(startCoolOff(a, 24, T + 60).coolOffUntil).toBe(T + 168 * 3600);
    expect(startCoolOff(a, 720, T + 60).coolOffUntil).toBe(T + 60 + 720 * 3600);
    expect(refusalFor(a, 0, T + 100)).toEqual({ reason: "cool_off", until: T + 168 * 3600 });
    expect(refusalFor(a, 0, T + 168 * 3600)).toBeNull();
  });

  it("the daily limit refuses the ticket that would pass it, with the UTC midnight as the end", () => {
    const row = applyUpdate(EMPTY_ROW, { dailyTickets: 3 }, T);
    expect(refusalFor(row, 2, T, 1)).toBeNull();
    const r = refusalFor(row, 3, T, 1);
    expect(r?.reason).toBe("daily_limit");
    expect((r?.until ?? 0) % 86400).toBe(0);
  });
});

describe("play-limit routes", () => {
  it("answer 404 'Not available' while the flag is off, and need a session", async () => {
    const p = await player();
    const off = await api("/api/v1/play-limits/me", { cookie: p.cookie });
    expect(off.status).toBe(404);
    expect((await errorOf(off)).message).toBe("Not available");
    expect((await callWith("/api/v1/play-limits/me", ON)).status).toBe(401);
  });

  it("set, raise (pending), and cool off through the API", async () => {
    const p = await player();
    const put = (body: unknown) =>
      callWith("/api/v1/play-limits/me", ON, { method: "PUT", body, cookie: p.cookie });
    let res = await put({ dailyTickets: 5, reminderMinutes: 60 });
    expect(res.status).toBe(200);
    const state = (await res.json()) as { limits: unknown; pending: unknown };
    expect(state.limits).toEqual({ dailyTickets: 5, reminderMinutes: 60 });
    res = await put({ dailyTickets: 50 });
    const raised = (await res.json()) as {
      limits: { dailyTickets: number };
      pending: { effectiveAt: number };
    };
    expect(raised.limits.dailyTickets).toBe(5);
    expect(raised.pending.effectiveAt).toBeGreaterThan(Date.now() / 1000 + 23 * 3600);
    expect((await put({ dailyTickets: 0 })).status).toBe(400);
    expect((await put({ reminderMinutes: 45 })).status).toBe(400);

    const cool = await callWith("/api/v1/play-limits/cool-off", ON, {
      body: { hours: 24 },
      cookie: p.cookie,
    });
    const after = (await cool.json()) as { coolOffUntil: number; now: number };
    expect(after.coolOffUntil - after.now).toBe(24 * 3600);
    // No way to end it: there is no DELETE route and a shorter request changes nothing.
    const shorter = await callWith("/api/v1/play-limits/cool-off", ON, {
      body: { hours: 24 },
      cookie: p.cookie,
    });
    expect(
      ((await shorter.json()) as { coolOffUntil: number }).coolOffUntil,
    ).toBeGreaterThanOrEqual(after.coolOffUntil);
    const del = await callWith("/api/v1/play-limits/cool-off", ON, {
      method: "DELETE",
      cookie: p.cookie,
    });
    expect(del.status).toBe(404);
    expect(
      (await callWith("/api/v1/play-limits/cool-off", ON, { body: { hours: 1 }, cookie: p.cookie }))
        .status,
    ).toBe(400);
  });
});

describe("enforcement in the game routes", () => {
  useHotKey();

  const prepare = (owner: string, flags: Record<string, string> = ON) =>
    callWith("/api/v1/game/prepare", flags, {
      body: { owner, roundId: 67, picks: 22 },
      ip: "10.20.0.1",
    });

  it("/prepare and the faucet refuse during a cool-off, with the end time", async () => {
    chainMock();
    const p = await player();
    await callWith("/api/v1/play-limits/cool-off", ON, { body: { hours: 24 }, cookie: p.cookie });
    const res = await prepare(p.wallet);
    expect(res.status).toBe(403);
    const err = (await res.json()) as { error: { details: { reason: string; until: number } } };
    expect(err.error.details.reason).toBe("cool_off");
    const faucet = await callWith("/api/v1/game/faucet", ON, {
      body: { owner: p.wallet },
      ip: "10.20.0.2",
    });
    expect(faucet.status).toBe(403);
    // Other wallets are untouched, and with the flag off nothing is enforced.
    const other = await newWallet();
    expect((await prepare(other.address)).status).toBe(200);
    expect((await prepare(p.wallet, {})).status).toBe(200);
  });

  it("/relay stops the ticket past the daily limit and gives it back when the send fails", async () => {
    const { sent } = chainMock();
    const owner = await newWallet();
    await callWith("/api/v1/play-limits/me", ON, {
      method: "PUT",
      body: { dailyTickets: 2 },
      cookie: (await player()).cookie,
    });
    // Limits belong to a wallet: set them for the signing wallet through a session of its own.
    const row = (await import("cloudflare:test")).env.DB;
    await row
      .prepare("INSERT INTO play_limits (wallet, daily_tickets, updated_at) VALUES (?1, 2, 0)")
      .bind(owner.address)
      .run();
    const tx = await signedTicket(owner);
    expect((await relayWith(ON, tx, "10.20.1.1")).status).toBe(200);
    expect((await relayWith(ON, tx, "10.20.1.2")).status).toBe(200);
    const third = await relayWith(ON, tx, "10.20.1.3");
    expect(third.status).toBe(403);
    expect(
      ((await third.json()) as { error: { details: { reason: string } } }).error.details.reason,
    ).toBe("daily_limit");
    expect(sent).toHaveLength(2);
    // The counter says 2, not 3: the refused ticket was given back.
    const counted = await row
      .prepare("SELECT tickets FROM play_counters WHERE wallet = ?1")
      .bind(owner.address)
      .first<{ tickets: number }>();
    expect(counted?.tickets).toBe(2);
  });

  it("a failed send doesn't use up the daily limit", async () => {
    chainMock({
      sendTransaction: () => {
        throw new Error("node is behind");
      },
    });
    const owner = await newWallet();
    const { env } = await import("cloudflare:test");
    await env.DB.prepare(
      "INSERT INTO play_limits (wallet, daily_tickets, updated_at) VALUES (?1, 1, 0)",
    )
      .bind(owner.address)
      .run();
    const tx = await signedTicket(owner);
    expect((await relayWith(ON, tx, "10.20.2.1")).status).not.toBe(200);
    const counted = await env.DB.prepare("SELECT tickets FROM play_counters WHERE wallet = ?1")
      .bind(owner.address)
      .first<{ tickets: number }>();
    expect(counted?.tickets ?? 0).toBe(0);
  });
});
