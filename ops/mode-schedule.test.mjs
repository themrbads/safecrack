// Run with `node --test ops/`. No packages needed. The crank's mode rules (ADR 0012 B, D, F).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  FUNDED_GAP_SECS, IDLE_GAP_SECS, MAX_LIVE_POOLS, MIN_OPS_SOL, badModePool, badSchedule, mayOpenRound,
  modePoolsOf, openablePools, parseMinOpsSol, rentPerDay, roundAllowed,
} from "./mode-schedule.mjs";

const K = (n) => String(n).padStart(32, "1").slice(0, 32); // 32 chars of the base58 alphabet
const entry = (n, status = "live") => ({ mode: "beginner", address: K(n), vault: K(n + 111), poolId: n, status });

test("the real devnet.json has only usable mode pools, the classic pool first", () => {
  const d = JSON.parse(readFileSync(new URL("../deployments/devnet.json", import.meta.url), "utf8"));
  const bad = [];
  assert.equal(modePoolsOf(d, (m) => bad.push(m)).length, (d.modePools ?? []).filter((p) => p.status === "live" || p.status === "ended").length);
  assert.deepEqual(bad, []);
  assert.ok(d.cryptoPool.address);
  const live = (d.modePools ?? []).filter((p) => p.status === "live");
  assert.ok(live.length <= MAX_LIVE_POOLS);
});

test("a malformed entry is logged and skipped, never thrown", () => {
  const warnings = [];
  const out = modePoolsOf(
    { cryptoPool: { address: K(1) }, modePools: [null, { ...entry(2), address: "0xnope" }, { ...entry(3), status: "open" }, { ...entry(4), poolId: "4" }, entry(5), { ...entry(5) }, { ...entry(6), address: K(1) }] },
    (m) => warnings.push(m),
  );
  assert.deepEqual(out.map((p) => p.poolId), [5]);
  assert.equal(warnings.length, 6);
  assert.deepEqual(modePoolsOf({ modePools: "nope" }), []);
  assert.deepEqual(modePoolsOf(null), []);
  assert.equal(badModePool(entry(7)), null);
});

test("drafts are left alone, ended pools are kept so they can finish", () => {
  const out = modePoolsOf({ modePools: [entry(1, "draft"), entry(2, "ended"), entry(3)] });
  assert.deepEqual(out.map((p) => p.poolId), [2, 3]);
});

test("at most three pools may open rounds, and ended or registry-ended ones don't count", () => {
  const modes = [1, 2, 3, 4, 5].map((n) => entry(n));
  const warnings = [];
  assert.deepEqual([...openablePools(modes, null, 3, (m) => warnings.push(m))], [K(1), K(2), K(3)]);
  assert.equal(warnings.length, 2);
  const registry = new Map([[K(1), "ended"]]);
  assert.deepEqual([...openablePools(modes, registry)], [K(2), K(3), K(4)]);
  assert.deepEqual([...openablePools([entry(1, "ended"), entry(2)], null)], [K(2)]);
});

test("flipping a pool to ended or draft in the registry stops new rounds, even if devnet.json says live", () => {
  const modes = [entry(1), entry(2)];
  assert.deepEqual([...openablePools(modes, new Map([[K(2), "ended"]]))], [K(1)]);
  assert.deepEqual([...openablePools(modes, new Map([[K(1), "draft"]]))], [K(2)]);
  assert.deepEqual([...openablePools(modes, new Map([[K(1), "live"]]))], [K(1), K(2)]);
  // Registry unreadable: devnet.json alone decides.
  assert.equal(openablePools(modes, null).size, 2);
});

test("a played pool opens every round; an empty one is spaced", () => {
  const base = 1_000_000;
  assert.equal(mayOpenRound({ lockTs: base, lastLockTs: null, recentTickets: 0, carry: 0 }), true, "new pool");
  assert.equal(mayOpenRound({ lockTs: base + 900, lastLockTs: base, recentTickets: 3, carry: 0 }), true, "played");
  assert.equal(mayOpenRound({ lockTs: base + 900, lastLockTs: base, recentTickets: 0, carry: 0 }), false, "idle, 15 min later");
  assert.equal(mayOpenRound({ lockTs: base + IDLE_GAP_SECS - 1, lastLockTs: base, recentTickets: 0, carry: 0 }), false);
  assert.equal(mayOpenRound({ lockTs: base + IDLE_GAP_SECS, lastLockTs: base, recentTickets: 0, carry: 0 }), true, "idle, 2 h later");
  assert.equal(mayOpenRound({ lockTs: base + 900, lastLockTs: base, recentTickets: 0, carry: 5_000_000 }), false, "funded, 15 min later");
  assert.equal(mayOpenRound({ lockTs: base + FUNDED_GAP_SECS, lastLockTs: base, recentTickets: 0, carry: 5_000_000 }), true, "funded, 1 h later");
});

test("an idle 15-minute pool costs a fraction of an active one, in SOL of round rent", () => {
  const active = rentPerDay(900);
  const idle = (86_400 / IDLE_GAP_SECS) * 0.0031;
  assert.ok(Math.abs(active - 0.2976) < 0.001);
  assert.ok(idle < active / 7);
  assert.ok(rentPerDay(300) * 3 > 2.6, "three active 5-minute pools are the worst case");
});

test("MIN_OPS_SOL: only a positive number counts, anything else falls back to the default", () => {
  const warnings = [];
  const w = (m) => warnings.push(m);
  assert.equal(parseMinOpsSol(undefined, MIN_OPS_SOL, w), 2);
  assert.equal(parseMinOpsSol("5", MIN_OPS_SOL, w), 5);
  assert.equal(parseMinOpsSol("0.5", MIN_OPS_SOL, w), 0.5);
  assert.equal(warnings.length, 0);
  for (const bad of ["", "  ", "0", "-1", "2 SOL", "abc", "NaN", "Infinity"]) {
    assert.equal(parseMinOpsSol(bad, MIN_OPS_SOL, w), 2, JSON.stringify(bad));
  }
  assert.equal(warnings.length, 8);
});

test("an entry with a broken schedule or dates is skipped, so it can't throw inside openDueRounds", () => {
  const weekly = (windows) => ({ type: "weekly", windows });
  const w = { from: { day: 5, time: "18:00" }, to: { day: 0, time: "23:59" } };
  assert.equal(badSchedule(undefined), null);
  assert.equal(badSchedule({ type: "always" }), null);
  assert.equal(badSchedule(weekly([w])), null);
  for (const bad of [{ type: "weekly" }, weekly([]), weekly([{ ...w, from: { day: 7, time: "18:00" } }]), weekly([{ ...w, to: { day: 0, time: "24:00" } }]), weekly([null]), { type: "monthly" }]) {
    assert.ok(badSchedule(bad), JSON.stringify(bad));
  }
  const warnings = [];
  const out = modePoolsOf(
    { modePools: [{ ...entry(1), schedule: { type: "weekly" } }, { ...entry(2), startsAt: "soon" }, { ...entry(3), startsAt: 200, endsAt: 100 }, { ...entry(4), schedule: weekly([w]), startsAt: 100, endsAt: 200 }] },
    (m) => warnings.push(m),
  );
  assert.deepEqual(out.map((p) => p.poolId), [4]);
  assert.equal(warnings.length, 3);
  // The one that passes can be evaluated without throwing.
  assert.doesNotThrow(() => roundAllowed(out[0].schedule, out[0].startsAt, out[0].endsAt, 150));
  assert.throws(() => roundAllowed({ type: "weekly" }, null, null, 150), "what the check protects against");
});
