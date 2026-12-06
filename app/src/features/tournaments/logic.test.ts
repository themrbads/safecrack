import { DEFAULT_RULES, type PersonCard, type ScoringRules } from "@safecrack/shared";
import { describe, expect, it } from "vitest";
import type { MyScoring, TournamentView } from "./api";
import {
  avatarHue,
  entryWords,
  ordinal,
  personName,
  prizeSplit,
  prizeText,
  rulesWords,
  sortFor,
  tabOf,
  timeLines,
  verifyScoring,
} from "./logic";

const base = { startsAt: 10_000, endsAt: 20_000, registerUntil: 12_500 };
const card = (o: Partial<PersonCard> = {}): PersonCard => ({
  handle: null,
  displayName: null,
  avatar: "ring-0",
  href: null,
  hidden: false,
  wallet: null,
  ...o,
});

describe("tournament status and tabs", () => {
  it("puts each status on a tab", () => {
    expect(tabOf("live")).toBe("live");
    expect(tabOf("open")).toBe("upcoming");
    expect(tabOf("draft")).toBe("upcoming");
    expect(["scoring", "paid", "cancelled"].map((s) => tabOf(s as TournamentView["status"]))).toEqual(["past", "past", "past"]);
  });

  it("sorts live by nearest end, upcoming by nearest start and past newest first", () => {
    const t = (id: string, startsAt: number, endsAt: number) => ({ id, startsAt, endsAt }) as TournamentView;
    const list = [t("a", 5, 50), t("b", 1, 90), t("c", 3, 70)];
    expect(sortFor("live", list).map((x) => x.id)).toEqual(["a", "c", "b"]);
    expect(sortFor("upcoming", list).map((x) => x.id)).toEqual(["b", "c", "a"]);
    expect(sortFor("past", list).map((x) => x.id)).toEqual(["b", "c", "a"]);
  });
});

describe("countdown lines", () => {
  it("counts down to the start and the sign-up close while open", () => {
    expect(timeLines({ status: "open", ...base }, 10_000 - 3 * 3600 - 300)).toEqual(["Starts in 3h 05m", "Sign-up closes in 3h 46m"]);
  });
  it("counts down to the end while live and says when sign-up closed", () => {
    expect(timeLines({ status: "live", ...base }, 11_000)).toEqual(["Ends in 2h 30m", "Sign-up closes in 25:00"]);
    expect(timeLines({ status: "live", ...base }, 13_000)[1]).toBe("Sign-up is closed");
  });
  it("covers draft, scoring, paid and cancelled", () => {
    expect(timeLines({ status: "draft", ...base }, 10_000 - 90)[0]).toBe("Opens for play in 1:30");
    expect(timeLines({ status: "scoring", ...base }, 20_000 + 600)).toEqual([
      "Ended 10:00 ago",
      "Final points and prizes are being worked out",
    ]);
    expect(timeLines({ status: "paid", ...base }, 20_000 + 3 * 86_400)).toEqual(["Ended 3d 0h ago"]);
    expect(timeLines({ status: "cancelled", ...base }, 0)).toEqual(["Cancelled"]);
  });
});

describe("prizes", () => {
  it("says points only for a zero pot and formats play-USDC otherwise", () => {
    expect(prizeText("0")).toBe("Points only");
    expect(prizeText("50000000")).toMatch(/^50\.00 play-USDC$/);
  });
  it("splits the pot by basis points, rounding down", () => {
    expect(prizeSplit("100000001", [5000, 3000, 2000])).toEqual([
      { place: 1, amount: "50000000" },
      { place: 2, amount: "30000000" },
      { place: 3, amount: "20000000" },
    ]);
  });
  it("writes places as 1st 2nd 3rd 11th 22nd", () => {
    expect([1, 2, 3, 4, 11, 12, 22, 101].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "22nd", "101st"]);
  });
});

describe("words", () => {
  it("writes the default scoring rules in plain words", () => {
    const words = rulesWords({ ...DEFAULT_RULES, minRounds: 3 });
    expect(words[0]).toBe("1 point for each call you get right.");
    expect(words).toContain("A perfect ticket, all five calls right, adds 3 bonus points.");
    expect(words).toContain("Only your best ticket in each vault counts.");
    expect(words).toContain("Score in at least 3 vaults to be ranked and paid.");
    expect(words.at(-1)).toBe("Ties go to whoever made their last scoring ticket first.");
  });
  it("mentions best-of and tails only when the rules use them", () => {
    const words = rulesWords({ ...DEFAULT_RULES, bestRounds: 300, tails: "none", perfectBonus: 0 });
    expect(words).toContain("Only your best 300 vaults count.");
    expect(words).toContain("A ticket you tailed scores nothing. Only your own calls count.");
    expect(words.join(" ")).not.toContain("perfect ticket");
  });
  it("lists the entry rules, or says anyone can join", () => {
    expect(entryWords({})).toEqual(["Anyone can join"]);
    expect(entryWords({ minLevel: 3, minTickets: 1, inviteOnly: true, maxEntrants: 50 })).toEqual([
      "Level 3 or higher",
      "1 ticket played",
      "Invite only",
      "Up to 50 players",
    ]);
  });
});

describe("people", () => {
  it("never shows a hidden player's name or a wallet by itself", () => {
    expect(personName(card({ hidden: true, displayName: "Secret" }))).toBe("Hidden player");
    expect(personName(card({ displayName: "Ace", handle: "ace" }))).toBe("Ace");
    expect(personName(card({ handle: "ace" }))).toBe("@ace");
    expect(personName(card({ wallet: "W000xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" }))).toBe("W000…xxxx");
    expect(personName(card())).toBe("Player");
  });
  it("gives each avatar ring its own hue", () => {
    expect(avatarHue("ring-0")).toBe(0);
    expect(avatarHue("ring-3")).toBe(90);
    expect(avatarHue("odd")).toBe(0);
  });
});

describe("verify my row", () => {
  const rules: ScoringRules = { ...DEFAULT_RULES, minRounds: 1 };
  const me: MyScoring = {
    points: 4 + 8 + 2,
    rounds: [
      { round: "r1", ticket: "t1", correct: 4, perfect: false, points: 4 },
      { round: "r2", ticket: "t2", correct: 5, perfect: true, points: 8 },
      { round: "r3", ticket: "t3", correct: 2, perfect: false, points: 2 },
    ],
  };
  it("matches when the vaults add up to the reported points and the row", () => {
    expect(verifyScoring(rules, me, 14)).toMatchObject({ ok: true, computed: 14, reported: 14, row: 14, badRounds: [] });
    expect(verifyScoring(rules, me, null).ok).toBe(true);
  });
  it("flags a standings row that disagrees", () => {
    expect(verifyScoring(rules, me, 15)).toMatchObject({ ok: false, computed: 14, row: 15 });
  });
  it("flags a vault whose points don't follow the rules, and a wrong total", () => {
    const bad = { ...me, rounds: [{ ...me.rounds[0]!, points: 5 }, ...me.rounds.slice(1)] };
    expect(verifyScoring(rules, bad, null).badRounds).toEqual(["r1"]);
    expect(verifyScoring(rules, { ...me, points: 99 }, null).ok).toBe(false);
  });
  it("keeps only the best vaults when the rules say so", () => {
    const best2 = { ...rules, bestRounds: 2 };
    expect(verifyScoring(best2, { ...me, points: 12 }, 12)).toMatchObject({ ok: true, computed: 12 });
  });
});
