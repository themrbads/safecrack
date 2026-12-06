import { describe, expect, it } from "vitest";
import {
  canDo,
  canRemove,
  canSetRole,
  matchWinner,
  milli,
  rankScore,
  type RoundTicket,
  scoreTeam,
  slugFromName,
  TEAM_ACTIONS,
  TEAM_LIMITS,
  type TeamAction,
  type TeamRole,
  teamNameKey,
  teamNameProblem,
  teamSlugProblem,
  ticketScore,
  zCreateTeam,
  zInviteHandle,
} from "./teams";

const ROLES: (TeamRole | null)[] = ["captain", "officer", "member", null];

describe("role matrix", () => {
  // One row per action: captain, officer, member, outsider.
  const TABLE: Record<TeamAction, [boolean, boolean, boolean, boolean]> = {
    read: [true, true, true, false],
    post: [true, true, true, false],
    invite: [true, true, false, false],
    remove_member: [true, true, false, false],
    remove_officer: [true, false, false, false],
    set_role: [true, false, false, false],
    edit: [true, false, false, false],
    match: [true, false, false, false],
    transfer: [true, false, false, false],
    disband: [true, false, false, false],
    leave: [false, true, true, false],
  };

  it.each(TEAM_ACTIONS)("%s", (action) => {
    expect(ROLES.map((r) => canDo(r, action))).toEqual(TABLE[action]);
  });

  it("covers every action", () => {
    expect(Object.keys(TABLE).sort()).toEqual([...TEAM_ACTIONS].sort());
  });

  it("remove: the captain removes anyone else, an officer only members, nobody the captain", () => {
    const targets: (TeamRole | null)[] = ["captain", "officer", "member", null];
    expect(targets.map((t) => canRemove("captain", t))).toEqual([false, true, true, false]);
    expect(targets.map((t) => canRemove("officer", t))).toEqual([false, false, true, false]);
    expect(targets.map((t) => canRemove("member", t))).toEqual([false, false, false, false]);
    expect(targets.map((t) => canRemove(null, t))).toEqual([false, false, false, false]);
  });

  it("set role: only the captain, only officer or member, never the captain", () => {
    expect(canSetRole("captain", "member", "officer")).toBe(true);
    expect(canSetRole("captain", "officer", "member")).toBe(true);
    expect(canSetRole("captain", "member", "captain" as TeamRole)).toBe(false);
    expect(canSetRole("captain", "captain", "member")).toBe(false);
    expect(canSetRole("officer", "member", "officer")).toBe(false);
    expect(canSetRole(null, "member", "officer")).toBe(false);
  });
});

describe("names and slugs", () => {
  it("checks length, characters and protected words", () => {
    expect(teamNameProblem("Red Foxes")).toBeNull();
    expect(teamNameProblem("ab")).toBe("length");
    expect(teamNameProblem("x".repeat(33))).toBe("length");
    expect(teamNameProblem("<b>hi</b>")).toBe("chars");
    expect(teamNameProblem("Safecrack Official")).toBe("protected");
    expect(teamNameProblem("Safecrack Official", { admin: true })).toBeNull();
  });

  it("folds look-alike names to one key", () => {
    expect(teamNameKey("Red Foxes")).toBe(teamNameKey("red_foxes"));
    expect(teamNameKey("R3d F0xes")).toBe(teamNameKey("red foxes"));
    expect(teamNameKey("Red Fox")).not.toBe(teamNameKey("Red Foxes"));
  });

  it("slugs: shape, reserved words and the route names", () => {
    expect(teamSlugProblem("red-foxes")).toBeNull();
    expect(teamSlugProblem("ab")).toBe("length");
    expect(teamSlugProblem("Red Foxes")).toBe("chars");
    expect(teamSlugProblem("new")).toBe("reserved");
    expect(teamSlugProblem("leaderboard")).toBe("reserved");
    expect(slugFromName("Red Foxes!")).toBe("red-foxes");
    expect(slugFromName("  Ünï  Team ")).toBe("uni-team");
  });

  it("create body: tag upper-cased, presets only, plain text only", () => {
    const ok = zCreateTeam.safeParse({
      name: "Red Foxes",
      tag: "fox",
      colour: "ember",
      emblem: "bolt",
    });
    expect(ok.success && ok.data.tag).toBe("FOX");
    expect(ok.success && ok.data.visibility).toBe("public");
    const bad = (patch: object) =>
      zCreateTeam.safeParse({
        name: "Red Foxes",
        tag: "FOX",
        colour: "ember",
        emblem: "bolt",
        ...patch,
      }).success;
    expect(bad({ colour: "#ff0000" })).toBe(false);
    expect(bad({ emblem: "https://x.test/a.png" })).toBe(false);
    expect(bad({ tag: "F" })).toBe(false);
    expect(bad({ tag: "TOOLONG" })).toBe(false);
    expect(bad({ bio: "<script>" })).toBe(false);
    expect(bad({ bio: "x".repeat(281) })).toBe(false);
  });

  it("invite handle accepts @ and any case", () => {
    expect(zInviteHandle.parse({ handle: "@Ana_01" }).handle).toBe("ana_01");
  });
});

// Result mask 0b10110: legs 1, 2 and 4 are YES. A ticket's score is the legs it matches.
const MASK = 0b10110;
const t = (wallet: string, picks: number, extra: Partial<RoundTicket> = {}): RoundTicket => ({
  wallet,
  picks,
  poster: null,
  slot: 1,
  ...extra,
});

describe("ticketScore", () => {
  it("counts calls right", () => {
    expect(ticketScore(0b10110, MASK)).toBe(5);
    expect(ticketScore(0b01001, MASK)).toBe(0);
    expect(ticketScore(0b10111, MASK)).toBe(4);
  });
});

describe("scoreTeam: golden vectors", () => {
  const five = ["a", "b", "c", "d", "e"];

  it("five members, each best ticket counts, mean of five", () => {
    // scores: a 5, b 4, c 3, d 2, e 0 (no ticket)
    const r = scoreTeam(
      five,
      [t("a", 0b10110), t("b", 0b10111), t("c", 0b10001), t("d", 0b10000)],
      MASK,
    );
    expect(r.counted.map((m) => m.score)).toEqual([5, 4, 3, 2, 0]);
    expect(r.sumTop).toBe(14);
    expect(r.k).toBe(5);
    expect(r.score).toBeCloseTo(2.8);
    expect(r.played).toBe(4);
    expect(r.ranked).toBe(true);
  });

  it("uses the best of several tickets, so buying more tickets adds nothing", () => {
    const one = scoreTeam(five, [t("a", 0b10110)], MASK);
    const many = scoreTeam(
      five,
      [t("a", 0b10110), t("a", 0b10110, { slot: 2 }), t("a", 0b00000, { slot: 3 })],
      MASK,
    );
    expect(many.sumTop).toBe(one.sumTop);
  });

  it("size fairness: 25 members count the same as 5 when the best five match", () => {
    const big = Array.from({ length: 25 }, (_, i) => `m${String(i).padStart(2, "0")}`);
    const tickets = [
      t("m00", 0b10110),
      t("m01", 0b10110),
      t("m02", 0b10110),
      t("m03", 0b10110),
      t("m04", 0b10110),
    ];
    // every other member plays and scores 3
    for (const w of big.slice(5)) tickets.push(t(w, 0b10001));
    const r = scoreTeam(big, tickets, MASK);
    expect(r.k).toBe(5);
    expect(r.score).toBe(5);
    const small = scoreTeam(["m00", "m01", "m02", "m03", "m04"], tickets, MASK);
    expect(small.score).toBe(r.score);
  });

  it("an absent member costs the team points in a five-member roster", () => {
    const r = scoreTeam(
      five,
      [t("a", 0b10110), t("b", 0b10110), t("c", 0b10110), t("d", 0b10110)],
      MASK,
    );
    expect(r.score).toBeCloseTo(4);
  });

  it("three members: averaged over three slots, so a small team can still score 5", () => {
    const r = scoreTeam(["a", "b", "c"], [t("a", 0b10110), t("b", 0b10110), t("c", 0b10110)], MASK);
    expect(r.k).toBe(3);
    expect(r.score).toBe(5);
    expect(r.ranked).toBe(true);
  });

  it("under three members is unranked", () => {
    const r = scoreTeam(["a", "b"], [t("a", 0b10110), t("b", 0b10110)], MASK);
    expect(r.ranked).toBe(false);
  });

  it("a tail of a teammate counts for nothing", () => {
    const r = scoreTeam(
      ["a", "b", "c"],
      [t("a", 0b10110, { slot: 1 }), t("b", 0b10110, { poster: "a", slot: 2 }), t("c", 0b10000)],
      MASK,
    );
    expect(r.counted.find((m) => m.wallet === "b")?.score).toBe(0);
    expect(r.counted.find((m) => m.wallet === "a")?.score).toBe(5);
  });

  it("when several members tail the same outside poster only the earliest counts", () => {
    const r = scoreTeam(
      ["a", "b", "c"],
      [
        t("a", 0b10110, { poster: "outside", slot: 9 }),
        t("b", 0b10110, { poster: "outside", slot: 4 }),
        t("c", 0b10110, { poster: "outside", slot: 7 }),
      ],
      MASK,
    );
    expect(r.sumTop).toBe(5);
    expect(r.counted.find((m) => m.wallet === "b")?.score).toBe(5);
  });

  it("a member who tails and also picks alone keeps their own pick", () => {
    const r = scoreTeam(
      ["a", "b", "c"],
      [
        t("a", 0b10110, { poster: "outside", slot: 1 }),
        t("b", 0b10110, { poster: "outside", slot: 5 }),
        t("b", 0b10111, { slot: 6 }),
      ],
      MASK,
    );
    expect(r.counted.find((m) => m.wallet === "b")?.score).toBe(4);
  });

  it("ties are broken by wallet so the same input always gives the same counted list", () => {
    const tickets = [
      t("d", 0b10110),
      t("c", 0b10110),
      t("b", 0b10110),
      t("a", 0b10110),
      t("e", 0b10110),
    ];
    const r1 = scoreTeam(["a", "b", "c", "d", "e", "f"], tickets, MASK);
    const r2 = scoreTeam(["f", "e", "d", "c", "b", "a"], [...tickets].reverse(), MASK);
    expect(r1).toEqual(r2);
  });

  it("ignores tickets of non-members", () => {
    const r = scoreTeam(["a", "b", "c"], [t("zzz", 0b10110)], MASK);
    expect(r.sumTop).toBe(0);
    expect(r.played).toBe(0);
  });
});

describe("match and ranking numbers", () => {
  it("milli is exact enough to call a draw", () => {
    expect(milli(14, 5)).toBe(2800);
    expect(milli(5, 3)).toBe(1667);
    expect(milli(0, 0)).toBe(0);
  });

  it("winner and draw", () => {
    expect(matchWinner(2800, 2800)).toBe("draw");
    expect(matchWinner(2801, 2800)).toBe("a");
    expect(matchWinner(2800, 2801)).toBe("b");
  });

  it("rank score: more rounds at the same accuracy ranks higher (small samples are pulled down)", () => {
    const few = rankScore(4, 1); // 4 right out of 5 calls
    const many = rankScore(40, 10); // 40 right out of 50 calls: same 80%, ten times the evidence
    expect(many).toBeGreaterThan(few);
    expect(rankScore(0, 0)).toBe(0);
  });

  it("limits stay what the ADR says", () => {
    expect(TEAM_LIMITS.membersMax).toBe(25);
    expect(TEAM_LIMITS.topN).toBe(5);
    expect(TEAM_LIMITS.minRanked).toBe(3);
  });
});
