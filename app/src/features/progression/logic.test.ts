import { levelProgress } from "@safecrack/shared/progression";
import { describe, expect, it } from "vitest";
import type { Progress } from "./api";
import { badgeName, periodLabel, streakLines, timeLeft, unlocksSince } from "./logic";

const W = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const streaks = { win: { current: 0, best: 0 }, day: { current: 0, best: 0, freezes: 0, playedToday: false, lastDay: null } };

function progress(xp: number, badges: [string, number][] = []): Progress {
  return {
    wallet: W,
    level: levelProgress(xp),
    xp: { total: xp, fromPlay: xp, fromQuests: 0 },
    streaks,
    totals: { rounds: 0, tickets: 0, calls: 0, correct: 0, perfect: 0 },
    records: { bestWinStreak: 0, bestDayStreak: 0, bestDayCorrect: 0 },
    achievements: badges.map(([id, earnedAt]) => ({ id, tier: "bronze", earnedAt, round: null, evidence: [] })),
    rulesVersion: 1,
    updatedAt: null,
  };
}

describe("unlocksSince", () => {
  it("the first look only records what's there (no flood of old badges)", () => {
    const r = unlocksSince(null, progress(500, [["vaults-10", 1]]));
    expect(r.unlocks).toEqual([]);
    expect(r.seen).toEqual({ level: 3, badges: ["vaults-10"] });
  });

  it("new badges oldest first, then the level-up", () => {
    const seen = { level: 1, badges: [] };
    const r = unlocksSince(
      seen,
      progress(150, [
        ["win-streak-3", 20],
        ["vaults-10", 10],
      ]),
    );
    expect(r.unlocks.map((u) => u.key)).toEqual(["badge:vaults-10", "badge:win-streak-3", "level:2"]);
    expect(r.unlocks[2]?.title).toBe("Level 2");
  });

  it("shows each thing once, and a level going down (a rules rebuild) shows nothing", () => {
    const first = unlocksSince({ level: 1, badges: [] }, progress(150, [["vaults-10", 10]]));
    expect(unlocksSince(first.seen, progress(150, [["vaults-10", 10]])).unlocks).toEqual([]);
    const lower = unlocksSince({ level: 4, badges: ["vaults-10"] }, progress(150, []));
    expect(lower.unlocks).toEqual([]);
    expect(lower.seen.level).toBe(4);
    // A badge the server dropped stays seen, so it isn't toasted again if it comes back.
    expect(unlocksSince(lower.seen, progress(150, [["vaults-10", 10]])).unlocks).toEqual([]);
  });
});

describe("words", () => {
  it("timeLeft", () => {
    expect(timeLeft(1000, 1000)).toBe("under a minute");
    expect(timeLeft(1000 + 59, 1000)).toBe("under a minute");
    expect(timeLeft(1000 + 3600 * 3 + 20 * 60, 1000)).toBe("3 h 20 min");
    expect(timeLeft(1000 + 25 * 60, 1000)).toBe("25 min");
    expect(timeLeft(1000 + 3 * 86_400, 1000)).toBe("3 days");
    expect(timeLeft(0, 1000)).toBe("under a minute");
  });

  it("streak lines stay calm: no losing, no warnings", () => {
    const lines = streakLines({
      win: { current: 2, best: 5 },
      day: { current: 0, best: 4, freezes: 1, playedToday: false, lastDay: "2026-12-01" },
    });
    expect(lines.map((l) => l.value)).toEqual(["2", "0"]);
    expect(lines[1]?.note).toBe("Best 4 · 1 rest day saved");
    const text = JSON.stringify(lines).toLowerCase();
    for (const word of ["lose", "lost", "hurry", "don't miss", "expire", "broken"]) expect(text).not.toContain(word);
  });

  it("badge and period names", () => {
    expect(badgeName("vaults-10")).toBe("10 vaults");
    expect(badgeName("season-regular@winter-2026")).toBe("Season regular · Winter 2026");
    expect(badgeName("nope")).toBe("nope");
    expect(periodLabel("d-2026-12-04")).toBe("Fri 4 Dec");
    expect(periodLabel("w-2026-11-30")).toBe("Week of 30 Nov");
  });
});
