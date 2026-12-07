import { describe, expect, it } from "vitest";
import {
  checkEntry,
  defaultRegisterUntil,
  entryRulesSchema,
  nextWindow,
  type PlayerFacts,
  prizeSharesSchema,
  rulesFor,
  scoringRulesSchema,
  TOURNAMENT_ID_RE,
  windowAt,
} from "./tournaments";

const utc = (s: string) => Date.parse(s) / 1000;

describe("schedule templates", () => {
  it("daily runs midnight to midnight UTC", () => {
    const w = windowAt("daily", utc("2026-12-08T15:30:00Z"));
    expect(w).toMatchObject({
      id: "daily-2026-12-08",
      start: utc("2026-12-08T00:00:00Z"),
      end: utc("2026-12-09T00:00:00Z"),
    });
  });
  it("weekly starts on Monday 00:00 UTC", () => {
    // 2026-12-08 is a Tuesday: its week began Monday 7 Dec
    const w = windowAt("weekly", utc("2026-12-08T15:30:00Z"));
    expect(w.id).toBe("weekly-2026-12-07");
    expect(w.start).toBe(utc("2026-12-07T00:00:00Z"));
    expect(w.end - w.start).toBe(7 * 86400);
    // a Sunday still belongs to the week before it
    expect(windowAt("weekly", utc("2026-12-13T23:59:59Z")).id).toBe("weekly-2026-12-07");
    expect(windowAt("weekly", utc("2026-12-14T00:00:00Z")).id).toBe("weekly-2026-12-14");
  });
  it("monthly covers the calendar month, December into January", () => {
    const w = windowAt("monthly", utc("2026-12-31T23:00:00Z"));
    expect(w).toMatchObject({
      id: "monthly-2026-12",
      start: utc("2026-12-01T00:00:00Z"),
      end: utc("2027-01-01T00:00:00Z"),
    });
  });
  it("a season is eight weeks from the first Monday of its month", () => {
    // first Monday of November 2026 is the 2nd
    const w = windowAt("season", utc("2026-11-20T00:00:00Z"));
    expect(w.start).toBe(utc("2026-11-02T00:00:00Z"));
    expect(w.end).toBe(utc("2026-12-28T00:00:00Z"));
    expect(w.id).toBe("season-2026-s6");
    // the days after it ends still map to the season that began (until the next one starts)
    expect(windowAt("season", utc("2027-01-04T00:00:00Z")).id).toBe("season-2027-s1");
  });
  it("nextWindow gives exactly one follow-up and it starts where the last ended", () => {
    for (const kind of ["daily", "weekly", "monthly"] as const) {
      const w = windowAt(kind, utc("2026-12-08T12:00:00Z"));
      const n = nextWindow(w);
      expect(n.start).toBe(w.end);
      expect(n.id).not.toBe(w.id);
      expect(nextWindow(w).id).toBe(n.id);
    }
  });
  it("every id fits the id rule", () => {
    for (const kind of ["daily", "weekly", "monthly", "season"] as const) {
      expect(windowAt(kind, utc("2026-12-08T12:00:00Z")).id).toMatch(TOURNAMENT_ID_RE);
    }
  });
});

describe("rules and schemas", () => {
  it("default rules per kind validate", () => {
    for (const k of ["daily", "weekly", "monthly", "season", "final", "community"] as const) {
      expect(scoringRulesSchema.safeParse(rulesFor(k)).success).toBe(true);
    }
  });
  it("refuses prize shares over 100 percent", () => {
    expect(prizeSharesSchema.safeParse([5000, 3000, 2000]).success).toBe(true);
    expect(prizeSharesSchema.safeParse([6000, 3000, 2000]).success).toBe(false);
  });
  it("entry rules are all optional and bounded", () => {
    expect(entryRulesSchema.safeParse({}).success).toBe(true);
    expect(entryRulesSchema.safeParse({ minLevel: 0 }).success).toBe(false);
    expect(entryRulesSchema.safeParse({ maxEntrants: 1 }).success).toBe(false);
  });
});

const base = {
  status: "open" as const,
  startsAt: 1000,
  endsAt: 9000,
  registerUntil: 3000,
  entry: {},
};
const me: PlayerFacts = {
  signedIn: true,
  level: 1,
  tickets: 0,
  inCommunity: false,
  invited: false,
  sanctioned: false,
};
const failed = (checks: ReturnType<typeof checkEntry>) =>
  checks.filter((c) => !c.ok).map((c) => c.rule);

describe("checkEntry (rule matrix)", () => {
  it("open to everyone signed in", () => {
    expect(failed(checkEntry(base, 3, me, 1500))).toEqual([]);
  });
  it("tells the player what is missing before they try", () => {
    const t = {
      ...base,
      entry: { minLevel: 3, minTickets: 10, communityId: "abc", inviteOnly: true, maxEntrants: 3 },
    };
    const checks = checkEntry(t, 3, { ...me, level: 2, tickets: 4 }, 1500);
    expect(failed(checks)).toEqual(["level", "tickets", "community", "invite", "full"]);
    expect(checks.find((c) => c.rule === "level")?.text).toBe("You need level 3");
    expect(checks.find((c) => c.rule === "tickets")?.text).toBe("You need 6 more tickets");
  });
  it("passes when every rule is met", () => {
    const t = {
      ...base,
      entry: { minLevel: 3, minTickets: 10, communityId: "abc", inviteOnly: true, maxEntrants: 5 },
    };
    const ok = { ...me, level: 3, tickets: 10, inCommunity: true, invited: true };
    expect(failed(checkEntry(t, 4, ok, 1500))).toEqual([]);
  });
  it("closes when sign-up ends, the window ends or the tournament is over", () => {
    expect(failed(checkEntry(base, 0, me, 3000))).toEqual(["closed"]);
    expect(failed(checkEntry({ ...base, status: "paid" }, 0, me, 1500))).toEqual(["closed"]);
    expect(failed(checkEntry({ ...base, status: "draft" }, 0, me, 500))).toEqual(["closed"]);
  });
  it("needs a session and never explains a sanctions refusal", () => {
    expect(failed(checkEntry(base, 0, { ...me, signedIn: false }, 1500))).toEqual(["signin"]);
    const c = checkEntry(base, 0, { ...me, sanctioned: true }, 1500);
    expect(c.find((x) => x.rule === "sanctions")?.text).toBe("You can't join this tournament");
  });
  it("sign-up closes after the first quarter, at least an hour", () => {
    expect(defaultRegisterUntil(0, 86_400)).toBe(21_600);
    expect(defaultRegisterUntil(0, 3_600)).toBe(3_600);
  });
});
