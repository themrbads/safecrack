import { describe, expect, it } from "vitest";
import {
  ACHIEVEMENTS,
  dailyKey,
  levelForXp,
  levelProgress,
  MAX_LEVEL,
  parseQuestInstanceId,
  periodBounds,
  QUESTS,
  questInstanceId,
  questSet,
  weeklyKey,
  xpForLevel,
} from "./progression";

const at = (iso: string) => Date.parse(iso) / 1000;

describe("level curve", () => {
  it("is 100 × (L − 1)² and strictly increasing", () => {
    expect([1, 2, 3, 5, 10].map(xpForLevel)).toEqual([0, 100, 400, 1600, 8100]);
    for (let l = 1; l < MAX_LEVEL; l++) {
      expect(xpForLevel(l + 1) - xpForLevel(l)).toBeGreaterThan(0);
      expect(xpForLevel(l + 1) - xpForLevel(l)).toBe(100 * (2 * l - 1));
    }
  });

  it("levelForXp inverts it at every boundary (one short, exactly there)", () => {
    for (let l = 2; l <= MAX_LEVEL; l++) {
      expect(levelForXp(xpForLevel(l) - 1)).toBe(l - 1);
      expect(levelForXp(xpForLevel(l))).toBe(l);
    }
    expect(levelForXp(0)).toBe(1);
    expect(levelForXp(-5)).toBe(1);
    expect(levelForXp(Number.NaN)).toBe(1);
    expect(levelForXp(1e12)).toBe(MAX_LEVEL);
  });

  it("level is monotonic in XP", () => {
    let prev = 1;
    for (let xp = 0; xp < 200_000; xp += 37) {
      const l = levelForXp(xp);
      expect(l).toBeGreaterThanOrEqual(prev);
      prev = l;
    }
  });

  it("levelProgress gives the fraction through the level", () => {
    expect(levelProgress(250)).toEqual({ level: 2, xp: 250, floor: 100, next: 400, fraction: 0.5 });
    expect(levelProgress(xpForLevel(MAX_LEVEL)).next).toBeNull();
  });
});

describe("period keys (UTC)", () => {
  it("daily boundary at 23:59:59 and 00:00:00", () => {
    expect(dailyKey(at("2026-12-04T23:59:59Z"))).toBe("d-2026-12-04");
    expect(dailyKey(at("2026-12-05T00:00:00Z"))).toBe("d-2026-12-05");
  });

  it("weekly boundary is Monday 00:00:00", () => {
    // 2026-12-06 is a Sunday, 2026-12-07 a Monday.
    expect(weeklyKey(at("2026-12-06T23:59:59Z"))).toBe("w-2026-11-30");
    expect(weeklyKey(at("2026-12-07T00:00:00Z"))).toBe("w-2026-12-07");
  });

  it("periodBounds round-trips and rejects junk", () => {
    expect(periodBounds("d-2026-12-04")).toEqual({
      start: at("2026-12-04T00:00:00Z"),
      end: at("2026-12-05T00:00:00Z"),
    });
    expect(periodBounds("w-2026-12-07")).toEqual({
      start: at("2026-12-07T00:00:00Z"),
      end: at("2026-12-14T00:00:00Z"),
    });
    expect(periodBounds("w-2026-12-08")).toBeNull(); // a Tuesday
    expect(periodBounds("x-2026-12-08")).toBeNull();
    expect(periodBounds("d-2026-13-40")).toBeNull();
  });
});

describe("quest sets", () => {
  it("are 3 quests, picked from the date alone (same input, same set)", () => {
    const a = questSet("d-2026-12-04").map((q) => q.id);
    expect(a).toHaveLength(3);
    expect(questSet("d-2026-12-04").map((q) => q.id)).toEqual(a);
    expect(new Set(a).size).toBe(3);
    expect(questSet("w-2026-11-30")).toHaveLength(3);
  });

  it("vary across days and never include quests that aren't live", () => {
    const seen = new Set<string>();
    for (let d = 1; d <= 28; d++) {
      const key = `d-2027-01-${String(d).padStart(2, "0")}`;
      for (const q of questSet(key)) {
        seen.add(q.id);
        expect(q.since).not.toBeNull();
        expect(q.period).toBe("daily");
      }
    }
    expect(seen.size).toBeGreaterThan(3);
    expect(seen.has("special-1")).toBe(false);
  });

  it("has nothing before launch or for a bad key", () => {
    expect(questSet("d-2026-11-29")).toEqual([]);
    expect(questSet("nope")).toEqual([]);
  });

  it("covers all eight roadmap kinds", () => {
    expect(new Set(QUESTS.map((q) => q.kind)).size).toBe(8);
  });

  it("instance ids round-trip", () => {
    const w = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
    const id = questInstanceId(w, "d-2026-12-04", "run-5");
    expect(parseQuestInstanceId(id)).toEqual({
      wallet: w,
      periodKey: "d-2026-12-04",
      questId: "run-5",
    });
    expect(parseQuestInstanceId("nope")).toBeNull();
  });
});

describe("achievements", () => {
  it("ids are unique and every group has a ladder", () => {
    const ids = ACHIEVEMENTS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const g of [
      "winning-streak",
      "participation-streak",
      "accuracy",
      "sol-mastery",
      "btc-mastery",
      "vaults",
    ]) {
      expect(ACHIEVEMENTS.filter((a) => a.group === g).map((a) => a.tier)).toEqual([
        "bronze",
        "silver",
        "gold",
      ]);
    }
  });
});
