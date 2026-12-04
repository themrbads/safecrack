import { describe, expect, it } from "vitest";
import { MAX_LIVE_POOLS, type ModeSchedule, modeWindow, roundAllowed, weekOffset } from "./modes";

const DAY_SECS = 86_400;
const at = (iso: string) => Date.parse(iso) / 1000;
const WEEKEND: ModeSchedule = {
  type: "weekly",
  windows: [{ from: { day: 5, time: "18:00" }, to: { day: 0, time: "23:59" } }],
};

describe("weekOffset", () => {
  it("counts from Sunday 00:00 UTC", () => {
    expect(weekOffset(at("2026-12-06T00:00:00Z"))).toBe(0); // a Sunday
    expect(weekOffset(at("2026-12-04T18:00:00Z"))).toBe(5 * DAY_SECS + 18 * 3600); // Friday
    expect(weekOffset(-1)).toBe(4 * DAY_SECS - 1); // before the epoch still works
  });
});

describe("modeWindow: weekend mega (Fri 18:00 to Sun 23:59 UTC)", () => {
  it("is closed one second before Friday 18:00 and open at 18:00", () => {
    const fri = at("2026-12-04T18:00:00Z");
    expect(modeWindow(WEEKEND, null, null, fri - 1)).toEqual({
      open: false,
      opensAt: fri,
      closesAt: at("2026-12-07T00:00:00Z"),
      ended: false,
    });
    expect(modeWindow(WEEKEND, null, null, fri)).toMatchObject({
      open: true,
      closesAt: at("2026-12-07T00:00:00Z"),
    });
  });

  it("stays open across the Saturday to Sunday wrap of the UTC week", () => {
    expect(modeWindow(WEEKEND, null, null, at("2026-12-05T23:59:59Z")).open).toBe(true);
    expect(modeWindow(WEEKEND, null, null, at("2026-12-06T00:00:00Z")).open).toBe(true);
    expect(modeWindow(WEEKEND, null, null, at("2026-12-06T23:59:59Z")).open).toBe(true);
  });

  it("closes at Monday 00:00 and points at next Friday", () => {
    expect(modeWindow(WEEKEND, null, null, at("2026-12-07T00:00:00Z"))).toMatchObject({
      open: false,
      opensAt: at("2026-12-11T18:00:00Z"),
    });
  });

  it("has no daylight saving: the same UTC hours in March and October", () => {
    expect(modeWindow(WEEKEND, null, null, at("2027-03-26T18:00:00Z")).open).toBe(true);
    expect(modeWindow(WEEKEND, null, null, at("2027-10-29T17:59:59Z")).open).toBe(false);
  });

  it("respects starts_at and ends_at around the weekly windows", () => {
    const starts = at("2026-12-05T12:00:00Z"); // Saturday noon, inside a window
    const ends = at("2026-12-13T12:00:00Z"); // next Sunday noon
    expect(modeWindow(WEEKEND, starts, ends, at("2026-12-04T19:00:00Z"))).toMatchObject({
      open: false,
      opensAt: starts,
    });
    expect(modeWindow(WEEKEND, starts, ends, at("2026-12-12T09:00:00Z"))).toMatchObject({
      open: true,
      closesAt: ends,
    });
    expect(modeWindow(WEEKEND, starts, ends, ends)).toEqual({
      open: false,
      opensAt: null,
      closesAt: null,
      ended: true,
    });
  });
});

describe("modeWindow: always", () => {
  const s = 1_000;
  const e = 2_000;
  it("opens at starts_at and closes at ends_at (end exclusive)", () => {
    expect(modeWindow({ type: "always" }, s, e, s - 1)).toMatchObject({
      open: false,
      opensAt: s,
      closesAt: e,
    });
    expect(modeWindow({ type: "always" }, s, e, s)).toMatchObject({ open: true, closesAt: e });
    expect(modeWindow({ type: "always" }, s, e, e - 1).open).toBe(true);
    expect(modeWindow({ type: "always" }, s, e, e).ended).toBe(true);
  });
  it("is open forever without bounds", () => {
    expect(modeWindow({ type: "always" }, null, null, 5)).toEqual({
      open: true,
      opensAt: null,
      closesAt: null,
      ended: false,
    });
  });
});

describe("roundAllowed", () => {
  it("allows a round that locks inside the window, refuses one that locks at ends_at", () => {
    expect(roundAllowed({ type: "always" }, 0, 900, 899)).toBe(true);
    expect(roundAllowed({ type: "always" }, 0, 900, 900)).toBe(false);
    expect(roundAllowed(WEEKEND, null, null, at("2026-12-04T17:00:00Z"))).toBe(false);
    expect(roundAllowed(WEEKEND, null, null, at("2026-12-04T18:00:00Z"))).toBe(true);
  });
});

describe("crank port (ops/mode-schedule.mjs)", () => {
  it("gives the same answer as roundAllowed over a month of 7-minute steps", async () => {
    const path = new URL("../../../ops/mode-schedule.mjs", import.meta.url).href;
    const ops = (await import(/* @vite-ignore */ path)) as {
      roundAllowed: typeof roundAllowed;
      MAX_LIVE_POOLS: number;
    };
    expect(ops.MAX_LIVE_POOLS).toBe(MAX_LIVE_POOLS);
    const schedules: ModeSchedule[] = [
      { type: "always" },
      WEEKEND,
      {
        type: "weekly",
        windows: [
          { from: { day: 1, time: "09:00" }, to: { day: 1, time: "10:29" } },
          { from: { day: 3, time: "23:00" }, to: { day: 4, time: "00:59" } },
        ],
      },
    ];
    const start = at("2026-11-29T00:00:00Z");
    const bounds: [number | null, number | null][] = [
      [null, null],
      [start + 3 * DAY_SECS, start + 20 * DAY_SECS],
    ];
    for (const sch of schedules) {
      for (const [s, e] of bounds) {
        for (let t = start; t < start + 31 * DAY_SECS; t += 7 * 60) {
          expect(ops.roundAllowed(sch, s, e, t), `${sch.type} ${t}`).toBe(
            roundAllowed(sch, s, e, t),
          );
        }
      }
    }
  });
});
