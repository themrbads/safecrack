import { describe, expect, it } from "vitest";
import {
  type Action,
  actionKey,
  claimBatches,
  type CrankConfig,
  DEFAULT_CRANK_CONFIG,
  mayOpenRound,
  modePoolsOf,
  nextDueAt,
  openablePools,
  type PoolSnap,
  parseMinOpsSol,
  plan,
  planActions,
  type RoundSnap,
  type Snapshot,
} from "./crank-plan";
import type { ModeSchedule } from "./modes";

const NOW = 1_800_000_000;
const WEEKEND: ModeSchedule = {
  type: "weekly",
  windows: [{ from: { day: 5, time: "18:00" }, to: { day: 0, time: "23:59" } }],
};

const pool = (o: Partial<PoolSnap> = {}): PoolSnap => ({
  address: "PoolA",
  name: "crypto",
  kind: "oracle",
  retired: false,
  roundSecs: 900,
  priceWindowSecs: 60,
  nFeeds: 2,
  firstLockTs: NOW - 900 * 100,
  carry: 0,
  nextRound: 101,
  lastOpened: 100,
  lastClosed: 98,
  ...o,
});
const round = (o: Partial<RoundSnap> = {}): RoundSnap => ({
  address: "R100",
  pool: "PoolA",
  id: 100,
  lockTs: NOW - 900,
  endTs: NOW,
  state: 0,
  startRecorded: true,
  endRecorded: false,
  hasResult: false,
  ...o,
});
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  pools: [pool()],
  openRounds: [],
  unpaid: [],
  opsSol: 5,
  canOpen: new Set(),
  ...o,
});
const types = (a: Action[]) => a.map((x) => `${x.type}${"phase" in x ? x.phase : ""}`);

describe("gates agree with ops/mode-schedule.mjs", async () => {
  const ops = (await import(
    /* @vite-ignore */ new URL("../../../ops/mode-schedule.mjs", import.meta.url).href
  )) as typeof import("./crank-plan") & Record<string, never>;
  const o = ops as unknown as {
    mayOpenRound: typeof mayOpenRound;
    openablePools: typeof openablePools;
    modePoolsOf: typeof modePoolsOf;
    parseMinOpsSol: typeof parseMinOpsSol;
    MIN_OPS_SOL: number;
    IDLE_GAP_SECS: number;
    FUNDED_GAP_SECS: number;
    ACTIVITY_LOOKBACK: number;
    ROUND_RENT_SOL: number;
  };

  it("constants", async () => {
    const c = await import("./crank-plan");
    expect(c.MIN_OPS_SOL).toBe(o.MIN_OPS_SOL);
    expect(c.IDLE_GAP_SECS).toBe(o.IDLE_GAP_SECS);
    expect(c.FUNDED_GAP_SECS).toBe(o.FUNDED_GAP_SECS);
    expect(c.ACTIVITY_LOOKBACK).toBe(o.ACTIVITY_LOOKBACK);
    expect(c.ROUND_RENT_SOL).toBe(o.ROUND_RENT_SOL);
  });

  it("mayOpenRound over a grid", () => {
    for (const recentTickets of [0, 1, 7])
      for (const carry of [0, 5_000_000])
        for (const lastLockTs of [null, 1000])
          for (const dt of [0, 3599, 3600, 7199, 7200, 90_000]) {
            const x = { lockTs: 1000 + dt, lastLockTs, recentTickets, carry };
            expect(mayOpenRound(x), JSON.stringify(x)).toBe(o.mayOpenRound(x));
          }
  });

  it("parseMinOpsSol", () => {
    for (const raw of [undefined, "", "0", "2 SOL", "abc", "-1", "3", "0.5", " 4 "])
      expect(parseMinOpsSol(raw as string | undefined)).toBe(o.parseMinOpsSol(raw as never));
  });

  const A = "4yF8dthFGGqmy6rQoPkUdL3C71gpgXjNVveW7tS6Ttns";
  const V = "2SopYTn3qTv6ErLozifjGWdKVBaDYFEPiqSFaCMtMWh1";
  const mk = (n: number, extra: object = {}) => ({
    address: `${A.slice(0, -1)}${"abcdefghij"[n]}`,
    vault: V,
    poolId: 10 + n,
    mode: "weekend_mega",
    status: "live",
    ...extra,
  });
  const deployment = {
    cryptoPool: { address: A },
    sportsPool: { address: "x" },
    modePools: [
      mk(0),
      mk(1, { status: "draft" }),
      mk(2, { status: "ended" }),
      mk(3, { schedule: { type: "weekly", windows: [] } }),
      mk(4, { startsAt: 10, endsAt: 5 }),
      { ...mk(5), address: A }, // duplicate of the crypto pool
      mk(6, { retired: true }),
      mk(7),
      mk(8),
      mk(9),
      "junk",
    ],
  };

  it("modePoolsOf keeps and drops the same entries, with the same warnings", () => {
    const wa: string[] = [];
    const wb: string[] = [];
    const a = modePoolsOf(deployment, (m) => wa.push(m));
    const b = o.modePoolsOf(deployment as never, (m: string) => wb.push(m));
    expect(a).toEqual(b);
    expect(wa).toEqual(wb);
    expect(a.length).toBeGreaterThan(2);
  });

  it("openablePools: cap, ended, registry draft and an unreadable registry", () => {
    const modes = modePoolsOf(deployment);
    for (const registry of [
      null,
      new Map([[modes[0]?.address as string, "ended"]]),
      new Map([[modes[1]?.address as string, "draft"]]),
    ])
      for (const max of [1, 2, 3])
        expect([...openablePools(modes, registry, max)]).toEqual([
          ...o.openablePools(modes as never, registry as never, max),
        ]);
  });
});

describe("opening rounds", () => {
  it("opens the ids whose lock is within two rounds, starting at nextRound", () => {
    // Round 100 locks at NOW; 101 (NOW+900) and 102 (NOW+1800) are within 2*900 s, 103 (NOW+2700) is not.
    const a = planActions(snap(), NOW);
    expect(a.map((x) => (x.type === "open_round" ? x.roundId : -1))).toEqual([101, 102]);
  });

  it("skips ids already opened (nextRound) and never opens for retired or manual pools", () => {
    expect(
      planActions(snap({ pools: [pool({ nextRound: 102 })] }), NOW).map(
        (x) => x.type === "open_round" && x.roundId,
      ),
    ).toEqual([102]);
    expect(planActions(snap({ pools: [pool({ retired: true })] }), NOW)).toEqual([]);
    expect(planActions(snap({ pools: [pool({ kind: "manual" })] }), NOW)).toEqual([]);
  });

  it("before the first lock it starts at round 0", () => {
    const p = pool({ firstLockTs: NOW + 600, nextRound: 0, lastOpened: null, lastClosed: null });
    expect(
      planActions(snap({ pools: [p] }), NOW).map((x) => x.type === "open_round" && x.roundId),
    ).toEqual([0, 1]);
  });

  describe("vault-mode pools", () => {
    const friday = Date.parse("2026-12-04T19:00:00Z") / 1000; // inside Fri 18:00 to Sun 23:59
    const mode = (o: Partial<PoolSnap> = {}): PoolSnap =>
      pool({
        address: "ModeA",
        name: "weekend pool",
        roundSecs: 3600,
        firstLockTs: friday - 3600 * 5,
        nextRound: 6,
        lastOpened: 5,
        mode: { schedule: WEEKEND, startsAt: null, endsAt: null },
        activity: { tickets: 3, lastLockTs: friday },
        ...o,
      });
    const allow = new Set(["ModeA"]);

    it("opens inside the window when the gate, balance and activity allow", () => {
      const a = planActions(snap({ pools: [mode()], canOpen: allow }), friday);
      expect(a.length).toBeGreaterThan(0);
      expect(a.every((x) => x.type === "open_round")).toBe(true);
    });

    it("opens nothing outside the window", () => {
      const sat = Date.parse("2026-12-02T10:00:00Z") / 1000; // a Wednesday
      const p = mode({ firstLockTs: sat - 3600 * 5 });
      expect(planActions(snap({ pools: [p], canOpen: allow }), sat)).toEqual([]);
    });

    it("opens nothing when the pool is not in canOpen, the balance is low or unknown", () => {
      expect(plan(snap({ pools: [mode()], canOpen: new Set() }), friday).actions).toEqual([]);
      expect(plan(snap({ pools: [mode()], canOpen: allow, opsSol: 1.99 }), friday).actions).toEqual(
        [],
      );
      expect(plan(snap({ pools: [mode()], canOpen: allow, opsSol: null }), friday).actions).toEqual(
        [],
      );
      expect(
        plan(snap({ pools: [mode()], canOpen: allow, opsSol: 2 }), friday).actions.length,
      ).toBeGreaterThan(0);
      expect(plan(snap({ pools: [mode()], canOpen: allow, opsSol: 1 }), friday).notes[0]).toMatch(
        /not allowed/,
      );
    });

    it("fails closed when activity is unknown for a pool that has rounds", () => {
      const { activity: _a, ...rest } = mode();
      const r = plan(snap({ pools: [rest as PoolSnap], canOpen: allow }), friday);
      expect(r.actions).toEqual([]);
      expect(r.notes[0]).toMatch(/activity unknown/);
    });

    it("an idle pool opens one round per two hours, a funded one per hour, a played one every round", () => {
      const idle = mode({ activity: { tickets: 0, lastLockTs: friday } });
      const ids = (p: PoolSnap) =>
        planActions(snap({ pools: [p], canOpen: allow }), friday).filter(
          (x) => x.type === "open_round",
        );
      expect(ids(idle).length).toBeLessThanOrEqual(1);
      expect(
        ids(mode({ activity: { tickets: 0, lastLockTs: friday }, carry: 1 })).length,
      ).toBeGreaterThanOrEqual(ids(idle).length);
      expect(ids(mode()).length).toBeGreaterThanOrEqual(ids(idle).length);
    });

    it("a new pool (nothing opened yet) needs no activity", () => {
      const { activity: _a, ...rest } = mode({ lastOpened: null, nextRound: 0 });
      expect(
        planActions(snap({ pools: [rest as PoolSnap], canOpen: allow }), friday).length,
      ).toBeGreaterThan(0);
    });
  });
});

describe("recording prices, settling and voiding", () => {
  it("records the start price from lock and the end price from end, each once", () => {
    const r = round({
      startRecorded: false,
      endRecorded: false,
      lockTs: NOW - 10,
      endTs: NOW + 890,
    });
    expect(
      types(planActions(snap({ openRounds: [r], pools: [pool({ nextRound: 200 })] }), NOW)),
    ).toEqual(["record_price0"]);
    const later = round({ startRecorded: true, endRecorded: false, endTs: NOW - 5 });
    expect(
      types(planActions(snap({ openRounds: [later], pools: [pool({ nextRound: 200 })] }), NOW)),
    ).toEqual(["record_price1"]);
  });

  it("stops asking for a price after window + 30 s (and then voids)", () => {
    const r = round({ startRecorded: false, lockTs: NOW - 61 - 30, endTs: NOW - 61 - 30 + 900 });
    const p = pool({ nextRound: 200 });
    // t = lock + 91: window (60) + grace (30) has passed by 1 s.
    expect(types(planActions(snap({ openRounds: [r], pools: [p] }), NOW))).toEqual([]);
    const late = round({
      startRecorded: false,
      endRecorded: false,
      lockTs: NOW - 2000,
      endTs: NOW - 1100,
    });
    expect(types(planActions(snap({ openRounds: [late], pools: [p] }), NOW))).toEqual([
      "void_round",
    ]);
  });

  it("settles the oldest round once both prices are in", () => {
    const r = round({ startRecorded: true, endRecorded: true });
    expect(
      types(planActions(snap({ openRounds: [r], pools: [pool({ nextRound: 200 })] }), NOW)),
    ).toEqual(["settle"]);
  });

  it("does not settle or void before the end time", () => {
    const r = round({ endTs: NOW + 1, startRecorded: true, endRecorded: true });
    expect(planActions(snap({ openRounds: [r], pools: [pool({ nextRound: 200 })] }), NOW)).toEqual(
      [],
    );
  });

  it("only the oldest open round can close", () => {
    const older = round({
      id: 100,
      address: "R100",
      endTs: NOW - 900,
      startRecorded: true,
      endRecorded: true,
    });
    const newer = round({
      id: 101,
      address: "R101",
      lockTs: NOW - 900,
      endTs: NOW,
      startRecorded: true,
      endRecorded: true,
    });
    const a = planActions(
      snap({ openRounds: [newer, older], pools: [pool({ nextRound: 200 })] }),
      NOW,
    );
    expect(a.map((x) => ("round" in x ? `${x.type}:${x.round}` : x.type))).toEqual(["settle:R100"]);
  });

  it("a manual pool settles when it has a result and never records prices", () => {
    const p = pool({ kind: "manual", nextRound: 200 });
    const noResult = round({ hasResult: false });
    expect(planActions(snap({ pools: [p], openRounds: [noResult] }), NOW)).toEqual([]);
    expect(
      types(planActions(snap({ pools: [p], openRounds: [round({ hasResult: true })] }), NOW)),
    ).toEqual(["settle"]);
  });

  it("rounds of a retired pool are still finished", () => {
    const r = round({ startRecorded: true, endRecorded: true });
    expect(
      types(planActions(snap({ pools: [pool({ retired: true })], openRounds: [r] }), NOW)),
    ).toEqual(["settle"]);
  });

  it("ignores rounds that are not open", () => {
    expect(
      planActions(
        snap({ pools: [pool({ nextRound: 200 })], openRounds: [round({ state: 1 })] }),
        NOW,
      ),
    ).toEqual([]);
  });
});

describe("claims", () => {
  const unpaid = (n: number, id = 7) => ({
    pool: "PoolA",
    round: `R${id}`,
    roundId: id,
    tickets: Array.from({ length: n }, (_, i) => `T${id}-${i}`),
  });
  const quiet = pool({ nextRound: 200 });

  it("batches tickets and caps the transactions planned per pass", () => {
    expect(claimBatches(["a", "b", "c", "d", "e", "f", "g"], 3)).toEqual([
      ["a", "b", "c"],
      ["d", "e", "f"],
      ["g"],
    ]);
    expect(claimBatches([], 3)).toEqual([]);
    expect(claimBatches(["a", "b"], 0)).toEqual([["a"], ["b"]]);
    const cfg: CrankConfig = { ...DEFAULT_CRANK_CONFIG, claimBatch: 2, maxPayBatches: 3 };
    const a = planActions(snap({ pools: [quiet], unpaid: [unpaid(5), unpaid(5, 8)] }), NOW, cfg);
    expect(a.map((x) => (x.type === "claim" ? x.tickets.length : 0))).toEqual([2, 2, 1]);
  });

  it("claim keys are unique per batch", () => {
    const a = planActions(snap({ pools: [quiet], unpaid: [unpaid(7)] }), NOW);
    expect(new Set(a.map(actionKey)).size).toBe(a.length);
  });
});

describe("nextDueAt", () => {
  const quiet = pool({ nextRound: 101, firstLockTs: NOW - 900 * 100 });

  it("is the next open slot when no round needs anything", () => {
    // Ids up to 102 are within the look-ahead at NOW; 103 locks at NOW+2700 so it opens at NOW+900.
    expect(nextDueAt(snap({ pools: [quiet] }), NOW)).toBe(NOW + 900);
  });

  it("wakes for lock, window expiry and end of an open round", () => {
    const r = round({
      lockTs: NOW + 100,
      endTs: NOW + 1000,
      startRecorded: false,
      endRecorded: false,
    });
    expect(nextDueAt(snap({ pools: [pool({ retired: true })], openRounds: [r] }), NOW)).toBe(
      NOW + 100,
    );
    const r2 = round({
      lockTs: NOW - 5,
      endTs: NOW + 1000,
      startRecorded: true,
      endRecorded: false,
    });
    expect(nextDueAt(snap({ pools: [pool({ retired: true })], openRounds: [r2] }), NOW)).toBe(
      NOW + 1000,
    );
    const r3 = round({
      lockTs: NOW - 30,
      endTs: NOW + 1000,
      startRecorded: false,
      endRecorded: false,
    });
    // lock passed, start price still missing: the next moment that matters is lock + window + 1 (void).
    expect(nextDueAt(snap({ pools: [pool({ retired: true })], openRounds: [r3] }), NOW)).toBe(
      NOW - 30 + 61,
    );
  });

  it("is null when nothing is scheduled", () => {
    expect(nextDueAt(snap({ pools: [pool({ retired: true })] }), NOW)).toBeNull();
  });

  it("agrees with plan(): at the due time the plan is not empty, just before it is", () => {
    const r = round({
      lockTs: NOW + 100,
      endTs: NOW + 1000,
      startRecorded: false,
      endRecorded: false,
    });
    const s = snap({ pools: [pool({ nextRound: 400, retired: false })], openRounds: [r] });
    const due = nextDueAt(s, NOW) as number;
    expect(planActions(s, due - 1)).toEqual([]);
    expect(planActions(s, due).length).toBeGreaterThan(0);
  });
});

/**
 * A literal port of ops/crank.mjs `tickPool` decisions (no sends), run against random snapshots. The
 * planner must emit the same opens, prices, and closes. Claims are checked separately above.
 */
describe("matches the old crank on random snapshots", async () => {
  const ops = (await import(
    /* @vite-ignore */ new URL("../../../ops/mode-schedule.mjs", import.meta.url).href
  )) as {
    roundAllowed: (s: unknown, a: unknown, b: unknown, t: number) => boolean;
    mayOpenRound: typeof mayOpenRound;
  };

  function oldCrank(s: Snapshot, t: number): string[] {
    const out: string[] = [];
    for (const p of s.pools) {
      const oracle = p.kind === "oracle";
      const mode = p.mode;
      const canOpen = !mode || (s.canOpen.has(p.address) && s.opsSol !== null && s.opsSol >= 2);
      if (oracle && !p.retired) {
        const secs = p.roundSecs;
        const first = p.firstLockTs;
        let id = t < first ? 0 : Math.floor((t - first) / secs) + 1;
        id = Math.max(id, p.nextRound);
        let activity: { tickets: number; lastLockTs: number | null } | null = null;
        const skip = mode && p.lastOpened !== null && !p.activity;
        for (; first + id * secs - t <= 2 * secs; id++) {
          const lockTs = first + id * secs;
          if (mode) {
            if (
              skip ||
              !canOpen ||
              !ops.roundAllowed(mode.schedule, mode.startsAt, mode.endsAt, lockTs)
            )
              continue;
            activity ??= p.activity ? { ...p.activity } : { tickets: 0, lastLockTs: null };
            if (
              !ops.mayOpenRound({
                lockTs,
                lastLockTs: activity.lastLockTs,
                recentTickets: activity.tickets,
                carry: p.carry,
              })
            )
              continue;
            activity.lastLockTs = lockTs;
          }
          out.push(`open:${p.address}:${id}`);
        }
      }
      const rounds = s.openRounds.filter((r) => r.pool === p.address).sort((a, b) => a.id - b.id);
      for (const [i, r] of rounds.entries()) {
        if (oracle) {
          if (t >= r.lockTs && !r.startRecorded && t <= r.lockTs + p.priceWindowSecs + 30)
            out.push(`price:${r.address}:0`);
          if (t >= r.endTs && !r.endRecorded && t <= r.endTs + p.priceWindowSecs + 30)
            out.push(`price:${r.address}:1`);
        }
        if (i !== 0 || t < r.endTs) continue;
        const ready = oracle ? r.startRecorded && r.endRecorded : r.hasResult;
        const missed = oracle
          ? (!r.startRecorded && t > r.lockTs + p.priceWindowSecs) ||
            (!r.endRecorded && t > r.endTs + p.priceWindowSecs)
          : false;
        if (ready) out.push(`settle:${r.address}`);
        else if (missed) out.push(`void:${r.address}`);
      }
    }
    return out;
  }

  const label = (a: Action) =>
    a.type === "open_round"
      ? `open:${a.pool}:${a.roundId}`
      : a.type === "record_price"
        ? `price:${a.round}:${a.phase}`
        : a.type === "settle"
          ? `settle:${a.round}`
          : a.type === "void_round"
            ? `void:${a.round}`
            : "claim";

  // A tiny deterministic generator so a failure reproduces.
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;

  it("2,000 random worlds give the same actions", () => {
    for (let n = 0; n < 2000; n++) {
      const t = NOW + Math.floor(rnd() * 400_000);
      const pools: PoolSnap[] = [];
      const openRounds: RoundSnap[] = [];
      const canOpen = new Set<string>();
      for (let k = 0; k < 1 + Math.floor(rnd() * 4); k++) {
        const roundSecs = pick([300, 900, 3600]);
        const first = t - Math.floor(rnd() * 200) * roundSecs - Math.floor(rnd() * roundSecs);
        const opened = Math.floor((t - first) / roundSecs);
        const isMode = rnd() < 0.5;
        const p: PoolSnap = {
          address: `P${k}`,
          name: `p${k}`,
          kind: rnd() < 0.85 ? "oracle" : "manual",
          retired: rnd() < 0.15,
          roundSecs,
          priceWindowSecs: pick([30, 60, 120]),
          nFeeds: 2,
          firstLockTs: first,
          carry: pick([0, 0, 5_000_000]),
          nextRound: Math.max(0, opened - Math.floor(rnd() * 3) + 1),
          lastOpened: opened,
          lastClosed: Math.max(0, opened - 3),
          ...(isMode
            ? {
                mode: pick([
                  { schedule: WEEKEND, startsAt: null, endsAt: null },
                  { schedule: { type: "always" as const }, startsAt: null, endsAt: t + 4000 },
                ]),
                activity:
                  rnd() < 0.8
                    ? { tickets: pick([0, 0, 4]), lastLockTs: t - Math.floor(rnd() * 20_000) }
                    : undefined,
              }
            : {}),
        };
        pools.push(p);
        if (isMode && rnd() < 0.7) canOpen.add(p.address);
        for (let j = 0; j < Math.floor(rnd() * 3); j++) {
          const id = Math.max(0, opened - 2 + j);
          const lockTs = first + id * roundSecs;
          openRounds.push({
            address: `P${k}-R${id}`,
            pool: p.address,
            id,
            lockTs,
            endTs: lockTs + roundSecs,
            state: 0,
            startRecorded: rnd() < 0.7,
            endRecorded: rnd() < 0.4,
            hasResult: rnd() < 0.5,
          });
        }
      }
      const s: Snapshot = {
        pools,
        openRounds,
        unpaid: [],
        opsSol: pick([null, 0.5, 1.99, 2, 9]),
        canOpen,
      };
      expect(plan(s, t).actions.map(label), `world ${n}`).toEqual(oldCrank(s, t));
    }
  });
});
