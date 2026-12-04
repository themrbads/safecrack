import { describe, expect, it } from "vitest";
import {
  type CommunityRole,
  canDo,
  canSetRole,
  nameProblem,
  skeleton,
  slugProblem,
  zCreateCommunity,
} from "./communities";

describe("slugProblem", () => {
  it.each([
    ["sol", null],
    ["nigerian-safecrackers", "protected"],
    ["ab", "length"],
    ["a".repeat(31), "length"],
    ["Bad", "chars"],
    ["-dash", "chars"],
    ["double--dash", "chars"],
    ["discover", "reserved"],
    ["0fficial-club", "protected"],
    ["safe-crack-fans", "protected"],
    ["5afecrack", "protected"],
    ["sol-traders", null],
  ])("%s -> %s", (slug, want) => {
    expect(slugProblem(slug)).toBe(want);
  });

  it("lets admins use protected and reserved words", () => {
    expect(slugProblem("safecrack-beginners", { admin: true })).toBeNull();
    expect(slugProblem("discover", { admin: true })).toBeNull();
    expect(slugProblem("Bad", { admin: true })).toBe("chars");
  });
});

describe("nameProblem", () => {
  it.each([
    ["SOL Community", null],
    ["Lagos Callers", null],
    ["Ọ̀yọ́ traders", null],
    ["ab", "length"],
    ["<script>", "chars"],
    ["The 0fficial Vault", "protected"],
    ["S A F E C R A C K fans", "protected"],
    ["Safecrack Team", "protected"],
  ])("%s -> %s", (name, want) => {
    expect(nameProblem(name)).toBe(want);
  });

  it("skeleton folds look-alikes", () => {
    expect(skeleton("$4fe-Cr4ck")).toBe("safecrack");
    expect(skeleton("rnod")).toBe("mod");
  });
});

describe("role rules", () => {
  const roles: CommunityRole[] = ["owner", "admin", "mod", "member"];

  it("only owner and admin can edit settings; only owner can transfer or set admins", () => {
    expect(roles.filter((r) => canDo(r, "edit_settings"))).toEqual(["owner", "admin"]);
    expect(roles.filter((r) => canDo(r, "transfer_owner"))).toEqual(["owner"]);
    expect(roles.filter((r) => canDo(r, "set_admin"))).toEqual(["owner"]);
    expect(roles.filter((r) => canDo(r, "create_event"))).toEqual(["owner", "admin", "mod"]);
    expect(canDo(null, "invite")).toBe(false);
  });

  it("nobody demotes or promotes to owner directly", () => {
    for (const actor of roles) {
      for (const to of roles) expect(canSetRole(actor, "owner", to)).toBe(false);
      for (const from of roles) expect(canSetRole(actor, from, "owner")).toBe(false);
    }
  });

  it("admins manage mods and members, not other admins", () => {
    expect(canSetRole("admin", "member", "mod")).toBe(true);
    expect(canSetRole("admin", "mod", "member")).toBe(true);
    expect(canSetRole("admin", "admin", "member")).toBe(false);
    expect(canSetRole("admin", "member", "admin")).toBe(false);
    expect(canSetRole("owner", "admin", "member")).toBe(true);
    expect(canSetRole("mod", "member", "mod")).toBe(false);
    expect(canSetRole("member", "member", "mod")).toBe(false);
  });
});

describe("zCreateCommunity", () => {
  it("normalises the slug and fills defaults", () => {
    const r = zCreateCommunity.parse({ slug: " SOL-Fans ", name: "SOL fans" });
    expect(r).toMatchObject({ slug: "sol-fans", visibility: "public", joinMode: "open", tags: [] });
  });

  it("rejects unknown tags, too many tags and markup in rules", () => {
    expect(zCreateCommunity.safeParse({ slug: "x", name: "x", tags: ["nope"] }).success).toBe(
      false,
    );
    const six = ["sol", "btc", "defi", "news", "fun", "local"];
    expect(zCreateCommunity.safeParse({ slug: "x", name: "x", tags: six }).success).toBe(false);
    expect(zCreateCommunity.safeParse({ slug: "x", name: "x", rules: ["<b>hi</b>"] }).success).toBe(
      false,
    );
  });
});
