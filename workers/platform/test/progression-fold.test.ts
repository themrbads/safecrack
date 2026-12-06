// The pure fold: XP rules, streak rules and achievements at their edges (one short, exactly there).
import { type CallAsset, XP } from "@safecrack/shared";
import { describe, expect, it } from "vitest";
import {
  emptyState,
  type FoldRound,
  fold,
  type PeriodAgg,
  type Season,
} from "../src/progression/fold";
import { questStatus } from "../src/progression/quests";
import { picksFor } from "./progression-helpers";

const W = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const MASK = 0b10110;
const ASSETS: CallAsset[] = ["SOL", "BTC", "pair", "SOL", "BTC"];
const at = (iso: string) => Date.parse(iso) / 1000;
const T0 = at("2026-12-07T10:00:00Z"); // a Monday

let seq = 0;
/** A settled round at `time` with one ticket per score in `scores`. */
function round(time: number, scores: number[], opts: Partial<FoldRound> = {}): FoldRound {
  const id = String(++seq).padStart(6, "0");
  return {
    round: `round${id}`,
    time,
    state: 1,
    resultMask: MASK,
    closedSig: `settle${id}`,
    assets: ASSETS,
    special: false,
    tickets: scores.map((s, i) => ({
      address: `ticket${id}-${i}`,
      picks: picksFor(MASK, s),
      entrySlot: seq * 10 + i,
      entrySig: `enter${id}-${i}`,
    })),
    ...opts,
  };
}
const minutes = (n: number) => n * 60;
const days = (n: number) => n * 86_400;
const run = (rounds: FoldRound[], seasons: Season[] = []) => fold(W, emptyState(), rounds, seasons);
const has = (r: ReturnType<typeof run>, id: string) => r.achievements.some((a) => a.id === id);

describe("XP", () => {
  it("a ticket earns 10 + 5 per correct call; a perfect one +100", () => {
    const r = run([round(T0, [3]), round(T0 + minutes(15), [5])]);
    const tickets = r.ledger.filter((e) => e.source === "ticket").map((e) => e.amount);
    expect(tickets).toEqual([
      XP.ticket + 3 * XP.correctCall,
      XP.ticket + 5 * XP.correctCall + XP.perfect,
    ]);
  });

  it("caps ticket XP at 20 tickets per UTC day, and the cap resets at 00:00:00", () => {
    const sameDay = Array.from({ length: 21 }, (_, i) =>
      round(at("2026-12-07T23:00:00Z") + i, [2]),
    );
    const r = run([...sameDay, round(at("2026-12-08T00:00:00Z"), [2])]);
    const tickets = r.ledger.filter((e) => e.source === "ticket");
    expect(tickets).toHaveLength(21); // 20 on Monday, 1 on Tuesday
    expect(r.state.tickets).toBe(22); // still counted for stats and quests
  });

  it("voided rounds give nothing and change nothing", () => {
    const base = run([round(T0, [4])]);
    const withVoid = run([round(T0, [4]), round(T0 + 60, [5], { state: 2, resultMask: null })]);
    expect(withVoid.ledger).toHaveLength(base.ledger.length);
    expect({ ...withVoid.state, last: null }).toEqual({ ...base.state, last: null });
  });

  it("ledger ids are deterministic (same input, same rows)", () => {
    seq = 100;
    const a = run([round(T0, [3]), round(T0 + 900, [4])]);
    seq = 100;
    const b = run([round(T0, [3]), round(T0 + 900, [4])]);
    expect(a.ledger).toEqual(b.ledger);
  });

  it("refuses a round at or before the watermark (the evaluator refolds instead)", () => {
    const first = run([round(T0 + 900, [3])]);
    expect(() => fold(W, first.state, [round(T0, [3])], [])).toThrow(/watermark/);
  });
});

describe("winning streak (best ticket 3 of 5 or better)", () => {
  it("counts rounds played in a row; 2 is one short of the badge, 3 earns it", () => {
    const two = run([round(T0, [3]), round(T0 + 900, [1, 4])]);
    expect(two.state.win).toEqual({ current: 2, best: 2 });
    expect(has(two, "win-streak-3")).toBe(false);
    const three = run([round(T0, [3]), round(T0 + 900, [1, 4]), round(T0 + days(3), [5])]);
    expect(three.state.win.current).toBe(3); // skipped rounds and days don't break it
    expect(has(three, "win-streak-3")).toBe(true);
  });

  it("a miss (best ticket under 3) breaks it; a voided round neither breaks nor extends it", () => {
    const r = run([
      round(T0, [3]),
      round(T0 + 900, [5], { state: 2, resultMask: null }),
      round(T0 + 1800, [4]),
      round(T0 + 2700, [2, 1]),
    ]);
    expect(r.state.win).toEqual({ current: 0, best: 2 });
  });

  it("gives step XP from the second good round on", () => {
    const r = run([round(T0, [3]), round(T0 + 900, [3]), round(T0 + 1800, [3])]);
    expect(r.ledger.filter((e) => e.source === "win-streak").map((e) => e.amount)).toEqual([
      20, 30,
    ]);
  });
});

describe("participation streak (UTC days, one freeze per week)", () => {
  it("23:59:59 and 00:00:00 are different days", () => {
    const r = run([round(at("2026-12-07T23:59:59Z"), [3]), round(at("2026-12-08T00:00:00Z"), [3])]);
    expect(r.state.day.current).toBe(2);
  });

  it("the week's freeze covers one missed day; two missed days reset it", () => {
    const d = (n: number) => at("2026-12-07T12:00:00Z") + days(n);
    const r = run([round(d(0), [3]), round(d(1), [3]), round(d(3), [3])]); // missed day 2
    expect(r.state.day).toMatchObject({ current: 3, best: 3, freezes: 0 });
    const reset = run([round(d(0), [3]), round(d(1), [3]), round(d(4), [3])]); // missed 2 and 3
    expect(reset.state.day).toMatchObject({ current: 1, best: 2 });
  });

  it("a freeze is earned once per Monday-start week and you hold at most one", () => {
    const r = run([round(at("2026-12-07T12:00:00Z"), [3]), round(at("2026-12-14T12:00:00Z"), [3])]);
    expect(r.state.day.freezes).toBe(1);
  });

  it("a voided round doesn't count as playing that day", () => {
    const d = (n: number) => at("2026-12-07T12:00:00Z") + days(n);
    const r = run([
      round(d(0), [3]),
      round(d(1), [3], { state: 2, resultMask: null }),
      round(d(2), [3]),
    ]);
    expect(r.state.day.current).toBe(2); // day 1 was covered by the freeze, not by the void round
    expect(r.state.day.freezes).toBe(0);
  });

  it("2 days is one short of day-streak-3, 3 days earns it", () => {
    const d = (n: number) => at("2026-12-07T12:00:00Z") + days(n);
    expect(has(run([round(d(0), [1]), round(d(1), [1])]), "day-streak-3")).toBe(false);
    expect(has(run([round(d(0), [1]), round(d(1), [1]), round(d(2), [1])]), "day-streak-3")).toBe(
      true,
    );
  });
});

describe("achievements at their edges", () => {
  it("accuracy needs 50 calls: 9 tickets at 60% is one short, the 10th earns 55%", () => {
    const tickets = (n: number) => Array.from({ length: n }, (_, i) => round(T0 + i * 900, [3]));
    expect(has(run(tickets(9)), "accuracy-55")).toBe(false); // 45 calls
    const ten = run(tickets(10)); // 50 calls, 30 right = 60%
    expect(has(ten, "accuracy-55")).toBe(true);
    expect(has(ten, "accuracy-60")).toBe(true);
    expect(has(ten, "accuracy-65")).toBe(false);
  });

  it("SOL mastery needs 100 SOL calls (2 per ticket here)", () => {
    // picksFor flips the lowest legs first, so score 3 misses legs 0 and 1: SOL leg 0 wrong, leg 3 right (50%).
    // Score 4 misses leg 0 only: SOL 1 of 2. Perfect tickets: 2 of 2.
    const mix = (n: number) =>
      Array.from({ length: n }, (_, i) => round(T0 + i * 900, [i % 2 ? 5 : 4]));
    const r49 = run(mix(49)); // 98 SOL calls
    expect(r49.state.assets.SOL[1]).toBe(98);
    expect(has(r49, "sol-mastery-1")).toBe(false);
    const r50 = run(mix(50)); // 100 SOL calls, 75 right
    expect(r50.state.assets.SOL).toEqual([75, 100]);
    expect(has(r50, "sol-mastery-1")).toBe(true);
    expect(has(r50, "sol-mastery-3")).toBe(true);
  });

  it("vault milestones: 9 is one short of 10", () => {
    const rounds = (n: number) => Array.from({ length: n }, (_, i) => round(T0 + i * 900, [0]));
    expect(has(run(rounds(9)), "vaults-10")).toBe(false);
    expect(has(run(rounds(10)), "vaults-10")).toBe(true);
  });

  it("evidence carries the round's entry and settle signatures", () => {
    const r = run([round(T0, [5])]);
    const a = r.achievements.find((x) => x.id === "perfect-1");
    expect(a?.evidence).toEqual([
      expect.stringMatching(/^enter/),
      expect.stringMatching(/^settle/),
    ]);
    expect(a?.round).toMatch(/^round/);
  });

  it("personal best day: beating a best of 5+ earns it, equalling doesn't", () => {
    const d = (n: number) => at("2026-12-07T12:00:00Z") + days(n);
    const equal = run([round(d(0), [5]), round(d(1), [5])]);
    expect(has(equal, "personal-best-day")).toBe(false);
    const beat = run([round(d(0), [5]), round(d(1), [5]), round(d(1) + 900, [1])]);
    expect(has(beat, "personal-best-day")).toBe(true);
  });

  it("seasonal badges only count rounds inside the season", () => {
    const season = { id: "test", startsAt: T0, endsAt: T0 + days(30) };
    const inside = Array.from({ length: 50 }, (_, i) => round(T0 + i * 900, [1]));
    expect(has(run(inside, [season]), "season-regular@test")).toBe(true);
    const before = Array.from({ length: 50 }, (_, i) => round(T0 - days(1) + i, [1]));
    expect(has(run([...before, round(T0, [1])], [season]), "season-regular@test")).toBe(false);
  });
});

describe("quests", () => {
  it("run, rounds and days measure the period; beat-accuracy needs 10+ calls in both weeks", () => {
    const agg: PeriodAgg = {
      rounds: 3,
      tickets: 3,
      calls: 15,
      correct: 9,
      run: 0,
      maxRun: 5,
      days: 2,
      lastDay: null,
      ref: [5, 10],
      special: 0,
      done: {},
    };
    const q = (measure: string, target = 1) =>
      questStatus(
        {
          id: "x",
          kind: "run",
          measure,
          period: "weekly",
          name: "",
          description: "",
          target,
          xp: 1,
          since: "2026-11-30",
        } as never,
        agg,
      );
    expect(q("run", 5).done).toBe(true);
    expect(q("run", 6).done).toBe(false);
    expect(q("rounds", 3).done).toBe(true);
    expect(q("days", 3)).toMatchObject({ done: false, progress: 2 });
    expect(q("beatAccuracy").done).toBe(true); // 60% > 50%
    expect(
      questStatus(
        {
          id: "x",
          kind: "beatAccuracy",
          measure: "beatAccuracy",
          period: "weekly",
          name: "",
          description: "",
          target: 1,
          xp: 1,
          since: "2026-11-30",
        },
        { ...agg, ref: [5, 9] },
      ).locked,
    ).toBe(true);
  });

  it("completion is recorded in the round that finished it and stays done", () => {
    // Monday 2026-12-07's daily set includes whatever questSet picks; play enough to finish all
    // three that can be finished on a first day (beat-best needs an earlier day).
    const rounds = Array.from({ length: 6 }, (_, i) => round(T0 + i * 900, [5]));
    const r = run(rounds);
    const day = r.periods.get("d-2026-12-07");
    const done = Object.keys(day?.done ?? {});
    expect(done.length).toBeGreaterThan(0);
    expect(done).not.toContain("beat-best");
  });
});
