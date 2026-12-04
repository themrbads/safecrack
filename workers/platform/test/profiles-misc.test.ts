// Profile sections (verified badges need a signature) and the Drizzle mirror.
import { env } from "cloudflare:workers";
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { schema } from "../src/lib/db";
import { loadSections } from "../src/profiles/sections";

describe("profile sections", () => {
  it("labels an achievement verified only when it carries a signature", async () => {
    const s = await loadSections(env, "W", [
      {
        owner: "progression",
        load: async () => ({
          level: { level: 3, xp: 120, nextLevelXp: 200 },
          achievements: [
            { id: "a", name: "Perfect ticket", earnedAt: 1, evidence: [{ signature: "5ig" }] },
            { id: "b", name: "Claimed", earnedAt: 2, evidence: [{ signature: "" }] },
            { id: "c", name: "No proof", earnedAt: 3, evidence: [] },
          ],
        }),
      },
      {
        owner: "broken",
        load: async () => {
          throw new Error("down");
        },
      },
    ]);
    expect(s.level?.level).toBe(3);
    expect(s.achievements.map((a) => [a.id, a.verified, a.evidence.length])).toEqual([
      ["a", true, 1],
      ["b", false, 0],
      ["c", false, 0],
    ]);
    expect(s.tournaments).toEqual([]);
  });

  it("leaves out signatures for a hidden wallet seen by someone else", async () => {
    const s = await loadSections(
      env,
      "W",
      [
        {
          owner: "progression",
          load: async () => ({
            achievements: [
              { id: "a", name: "Perfect", earnedAt: 1, evidence: [{ signature: "5ig" }] },
            ],
          }),
        },
      ],
      { hideSignatures: true },
    );
    expect(s.achievements[0]).toMatchObject({ verified: true, evidence: [] });
  });
});

describe("D1 schema (profiles-stats)", () => {
  it("Drizzle tables match the migrated SQL tables", async () => {
    for (const table of [schema.profiles, schema.handleHistory]) {
      const config = getTableConfig(table);
      const info = await env.DB.prepare(`PRAGMA table_info(${config.name})`).all<{
        name: string;
      }>();
      expect(info.results.map((c) => c.name).sort()).toEqual(
        config.columns.map((c) => c.name).sort(),
      );
    }
  });
});
