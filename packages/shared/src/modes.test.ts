import { describe, expect, it } from "vitest";
import { MODE_IDS, MODE_INFO, modeConfigSchema, modeForPool, modeIndex } from "./modes";

const POOL = "6RUhY41uwTDhvkEFhfxzgSGNEpK9i3japHnQhkkW6LP7";
const MAIN = "4yF8dthFGGqmy6rQoPkUdL3C71gpgXjNVveW7tS6Ttns";

describe("modeForPool", () => {
  it("is classic without an index, for a missing pool and for an unknown pool", () => {
    expect(modeForPool(MAIN)).toBe("classic");
    expect(modeForPool(null, new Map())).toBe("classic");
    expect(modeForPool(undefined)).toBe("classic");
    expect(modeForPool(MAIN, modeIndex([{ pool: POOL, mode: "beginner" }]))).toBe("classic");
  });

  it("returns the registry mode and ignores unknown mode ids", () => {
    const index = modeIndex([
      { pool: POOL, mode: "beginner" },
      { pool: MAIN, mode: "not_a_mode" },
    ]);
    expect(modeForPool(POOL, index)).toBe("beginner");
    expect(modeForPool(MAIN, index)).toBe("classic");
  });
});

describe("modeConfigSchema", () => {
  const base = { mode: "beginner", pool: POOL, title: "Starter vault" };

  it("fills defaults", () => {
    const m = modeConfigSchema.parse(base);
    expect(m).toMatchObject({
      status: "draft",
      schedule: { type: "always" },
      theme: {},
      sponsor: null,
      startsAt: null,
      endsAt: null,
    });
  });

  it("accepts a weekend window that wraps into Sunday", () => {
    const m = modeConfigSchema.parse({
      ...base,
      mode: "weekend_mega",
      schedule: {
        type: "weekly",
        windows: [{ from: { day: 5, time: "18:00" }, to: { day: 0, time: "23:59" } }],
      },
    });
    expect(m.schedule.type).toBe("weekly");
  });

  it("rejects classic rows, markup in text, http sponsor links and bad windows", () => {
    expect(modeConfigSchema.safeParse({ ...base, mode: "classic" }).success).toBe(false);
    expect(modeConfigSchema.safeParse({ ...base, title: "<b>x</b>" }).success).toBe(false);
    expect(
      modeConfigSchema.safeParse({
        ...base,
        sponsor: { wallet: MAIN, name: "Acme", url: "http://acme.example" },
      }).success,
    ).toBe(false);
    expect(
      modeConfigSchema.safeParse({
        ...base,
        schedule: {
          type: "weekly",
          windows: [{ from: { day: 7, time: "00:00" }, to: { day: 0, time: "24:00" } }],
        },
      }).success,
    ).toBe(false);
    expect(modeConfigSchema.safeParse({ ...base, startsAt: 200, endsAt: 100 }).success).toBe(false);
    expect(modeConfigSchema.safeParse({ ...base, theme: { color: "#f00" } }).success).toBe(false);
  });

  it("has copy for every mode", () => {
    for (const id of MODE_IDS) expect(MODE_INFO[id].title.length).toBeGreaterThan(0);
  });
});
