// Contract 5: communityRole, memberIds and the registered "community" scope policy.
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  communityIdsOf,
  communityPolicy,
  communityRole,
  forgetAccess,
  memberIds,
  resetAccessCache,
} from "../src/communities/policy";
import { acceptGuidelines, canPostIn, scopePolicy } from "../src/safety";
import { randomAddress } from "./helpers";

const now = Math.floor(Date.now() / 1000);

async function community(
  id: string,
  opts: { visibility?: "public" | "private"; archived?: boolean } = {},
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO communities (id, slug, name, visibility, owner, created_at, updated_at,
       last_active_at, archived_at) VALUES (?1, ?1, ?1, ?2, 'owner', ?3, ?3, ?3, ?4)`,
  )
    .bind(id, opts.visibility ?? "public", now, opts.archived ? now : null)
    .run();
}

async function member(
  id: string,
  wallet: string,
  role: string,
  status: string,
  joinedAt = now,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO community_members (community_id, wallet, role, status, joined_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5)`,
  )
    .bind(id, wallet, role, status, joinedAt)
    .run();
}

const W = {
  owner: randomAddress(),
  admin: randomAddress(),
  mod: randomAddress(),
  member: randomAddress(),
  pending: randomAddress(),
  invited: randomAddress(),
  banned: randomAddress(),
  left: randomAddress(),
  outsider: randomAddress(),
};

async function populated(id: string, visibility: "public" | "private", archived = false) {
  await community(id, { visibility, archived });
  await member(id, W.owner, "owner", "active", now - 50);
  await member(id, W.admin, "admin", "active", now - 40);
  await member(id, W.mod, "mod", "active", now - 30);
  await member(id, W.member, "member", "active", now - 20);
  await member(id, W.pending, "member", "pending");
  await member(id, W.invited, "member", "invited");
  await member(id, W.banned, "mod", "banned");
  await member(id, W.left, "admin", "left");
}

beforeEach(() => resetAccessCache());

describe("communityRole", () => {
  it("returns the role only for active members", async () => {
    await populated("roles", "public");
    expect(await communityRole(env, "roles", W.owner)).toBe("owner");
    expect(await communityRole(env, "roles", W.admin)).toBe("admin");
    expect(await communityRole(env, "roles", W.mod)).toBe("mod");
    expect(await communityRole(env, "roles", W.member)).toBe("member");
    for (const w of [W.pending, W.invited, W.banned, W.left, W.outsider]) {
      expect(await communityRole(env, "roles", w)).toBeNull();
    }
    expect(await communityRole(env, "missing", W.owner)).toBeNull();
  });

  it("sees a change after forgetAccess", async () => {
    await community("cache");
    const w = randomAddress();
    expect(await communityRole(env, "cache", w)).toBeNull();
    await member("cache", w, "member", "active");
    expect(await communityRole(env, "cache", w)).toBeNull(); // still cached
    forgetAccess("cache", w);
    expect(await communityRole(env, "cache", w)).toBe("member");
  });
});

describe("memberIds", () => {
  it("lists active members oldest first and honours the limit", async () => {
    await populated("ids", "public");
    expect(await memberIds(env, "ids", 100)).toEqual([W.owner, W.admin, W.mod, W.member]);
    expect(await memberIds(env, "ids", 2)).toEqual([W.owner, W.admin]);
    expect(await memberIds(env, "ids", 0)).toEqual([]);
    expect(await memberIds(env, "nope", 10)).toEqual([]);
  });
});

describe("communityIdsOf", () => {
  it("maps wallets to public communities they are active in", async () => {
    await populated("of-pub", "public");
    await populated("of-priv", "private");
    await populated("of-arch", "public", true);
    const got = await communityIdsOf(env, [W.member, W.pending, W.outsider, W.member]);
    expect(got.get(W.member)).toContain("of-pub");
    expect(got.get(W.member)).not.toContain("of-priv");
    expect(got.get(W.member)).not.toContain("of-arch");
    expect(got.has(W.pending)).toBe(false);
    expect(got.has(W.outsider)).toBe(false);
    expect((await communityIdsOf(env, [])).size).toBe(0);
  });
});

describe("community scope policy", () => {
  it("is registered for the community scope kind", () => {
    expect(scopePolicy("community")).toBe(communityPolicy);
  });

  it("moderation's canPostIn reaches it: members post, outsiders and archived rooms are refused", async () => {
    await populated("seen", "private");
    await populated("gone", "public", true);
    for (const w of [W.member, W.outsider]) await acceptGuidelines(env, w);
    await env.DB.prepare(
      "INSERT OR IGNORE INTO players (wallet, created_at) VALUES (?1, 1), (?2, 1)",
    )
      .bind(W.member, W.outsider)
      .run();
    expect(await canPostIn(env, W.member, { kind: "community", id: "seen" }, "post")).toEqual({
      ok: true,
    });
    expect(await canPostIn(env, W.outsider, { kind: "community", id: "seen" }, "post")).toEqual({
      ok: false,
      reason: "privacy",
    });
    expect(await canPostIn(env, W.member, { kind: "community", id: "gone" }, "post")).toEqual({
      ok: false,
      reason: "privacy",
    });
    // Until the guidelines are accepted moderation refuses before the community is asked.
    expect(await canPostIn(env, W.admin, { kind: "community", id: "seen" }, "post")).toEqual({
      ok: false,
      reason: "guidelines",
    });
  });

  // [wallet, public read, private read, post (both), moderate: remove_content, ban, manage_roles]
  const matrix: [keyof typeof W, boolean, boolean, string, boolean, boolean, boolean][] = [
    ["owner", true, true, "ok", true, true, true],
    ["admin", true, true, "ok", true, true, false],
    ["mod", true, true, "ok", true, false, false],
    ["member", true, true, "ok", false, false, false],
    ["pending", true, false, "privacy", false, false, false],
    ["invited", true, false, "privacy", false, false, false],
    ["banned", true, false, "sanctioned", false, false, false],
    ["left", true, false, "privacy", false, false, false],
    ["outsider", true, false, "privacy", false, false, false],
  ];

  it.each(matrix)("%s", async (who, pubRead, privRead, post, remove, ban, roles) => {
    const pub = `pub-${who}`;
    const priv = `priv-${who}`;
    await populated(pub, "public");
    await populated(priv, "private");
    const w = W[who];
    expect(await communityPolicy.canRead(env, w, pub)).toBe(pubRead);
    expect(await communityPolicy.canRead(env, w, priv)).toBe(privRead);
    for (const id of [pub, priv]) {
      const v = await communityPolicy.canPost(env, w, id, "post");
      expect(v.ok ? "ok" : v.reason).toBe(post);
      expect(await communityPolicy.canModerate(env, w, id, "remove_content")).toBe(remove);
      expect(await communityPolicy.canModerate(env, w, id, "ban")).toBe(ban);
      expect(await communityPolicy.canModerate(env, w, id, "manage_roles")).toBe(roles);
    }
  });

  it("hides private communities from signed-out readers", async () => {
    await community("priv-anon", { visibility: "private" });
    await community("pub-anon");
    expect(await communityPolicy.canRead(env, null, "priv-anon")).toBe(false);
    expect(await communityPolicy.canRead(env, null, "pub-anon")).toBe(true);
  });

  it("denies a missing or undefined scope id", async () => {
    expect(await communityPolicy.canRead(env, W.owner, undefined)).toBe(false);
    expect(await communityPolicy.canRead(env, W.owner, "does-not-exist")).toBe(false);
    const v = await communityPolicy.canPost(env, W.owner, undefined, "message");
    expect(v).toEqual({ ok: false, reason: "privacy" });
    expect(await communityPolicy.roleOf?.(env, W.owner, undefined)).toBeNull();
  });

  it("archived communities are read-only for staff and closed to everyone else", async () => {
    await populated("arch", "public", true);
    expect(await communityPolicy.canRead(env, W.mod, "arch")).toBe(true);
    expect(await communityPolicy.canRead(env, W.member, "arch")).toBe(false);
    expect(await communityPolicy.canRead(env, null, "arch")).toBe(false);
    const v = await communityPolicy.canPost(env, W.owner, "arch", "post");
    expect(v).toEqual({ ok: false, reason: "privacy" });
  });

  it("roleOf matches communityRole", async () => {
    await populated("roleof", "private");
    expect(await communityPolicy.roleOf?.(env, W.admin, "roleof")).toBe("admin");
    expect(await communityPolicy.roleOf?.(env, W.banned, "roleof")).toBeNull();
  });
});
