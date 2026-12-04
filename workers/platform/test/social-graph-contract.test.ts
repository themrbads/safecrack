// Contract 3 (wave3-contracts.md): the graph helpers other workstreams call.
import { env } from "cloudflare:workers";
import { DEFAULT_PRIVACY } from "@safecrack/shared";
import { beforeEach, describe, expect, it } from "vitest";
import {
  areFriends,
  bellFollowerIds,
  clearGraphCache,
  followingIds,
  getPrivacy,
  isFollowing,
  mutedSet,
  recordActivity,
  severFollows,
} from "../src/social/graph";
import { randomAddress } from "./helpers";

const db = env.DB;

export async function resetSocial() {
  clearGraphCache();
  await db.batch(
    [
      "follows",
      "follow_counts",
      "follow_seen",
      "privacy_settings",
      "mutes",
      "activities",
      "player_discovery",
      "social_state",
    ].map((t) => db.prepare(`DELETE FROM ${t}`)),
  );
}

async function edge(a: string, b: string, status = "active", bell = 0) {
  await db
    .prepare(
      "INSERT INTO follows (follower, followee, status, notify_bell, created_at) VALUES (?, ?, ?, ?, 1)",
    )
    .bind(a, b, status, bell)
    .run();
}

beforeEach(resetSocial);

describe("follow reads", () => {
  it("isFollowing counts only accepted follows, areFriends needs both ways", async () => {
    const [a, b, c] = [randomAddress(), randomAddress(), randomAddress()];
    await edge(a, b);
    await edge(c, a, "pending");
    expect(await isFollowing(env, a, b)).toBe(true);
    expect(await isFollowing(env, b, a)).toBe(false);
    expect(await isFollowing(env, c, a)).toBe(false);
    expect(await isFollowing(env, a, a)).toBe(false);
    expect(await areFriends(env, a, b)).toBe(false);
    await edge(b, a);
    expect(await areFriends(env, a, b)).toBe(true);
    expect(await areFriends(env, b, a)).toBe(true);
  });

  it("followingIds lists accepted follows; bellFollowerIds only bell followers", async () => {
    const [a, b, c, d] = [randomAddress(), randomAddress(), randomAddress(), randomAddress()];
    await edge(a, b);
    await edge(a, c, "pending");
    await edge(d, b, "active", 1);
    expect(await followingIds(env, a)).toEqual([b]);
    expect(await bellFollowerIds(env, b)).toEqual([d]);
  });

  it("severFollows removes both directions and fixes counts, twice is harmless", async () => {
    const [a, b] = [randomAddress(), randomAddress()];
    await edge(a, b);
    await edge(b, a, "pending");
    await db.batch([
      db
        .prepare(
          "INSERT INTO follow_counts (wallet, following, followers, requests) VALUES (?, 1, 0, 1)",
        )
        .bind(a),
      db
        .prepare(
          "INSERT INTO follow_counts (wallet, following, followers, requests) VALUES (?, 0, 1, 0)",
        )
        .bind(b),
    ]);
    await severFollows(env, a, b);
    await severFollows(env, b, a);
    expect(await db.prepare("SELECT COUNT(*) n FROM follows").first("n")).toBe(0);
    const counts = await db
      .prepare(
        "SELECT wallet, followers, following, requests FROM follow_counts ORDER BY wallet = ?",
      )
      .bind(b)
      .all();
    expect(counts.results).toEqual([
      { wallet: a, followers: 0, following: 0, requests: 0 },
      { wallet: b, followers: 0, following: 0, requests: 0 },
    ]);
  });
});

describe("privacy and mutes", () => {
  it("defaults protect without hiding, stored rows win", async () => {
    const a = randomAddress();
    expect(await getPrivacy(env, a)).toEqual(DEFAULT_PRIVACY);
    const b = randomAddress();
    await db
      .prepare(
        `INSERT INTO privacy_settings (wallet, approve_followers, show_followers, show_following,
           show_activity, dm, appear_in_suggestions, updated_at) VALUES (?, 1, 0, 1, 0, 'nobody', 0, 1)`,
      )
      .bind(b)
      .run();
    expect(await getPrivacy(env, b)).toEqual({
      dm: "nobody",
      approveFollowers: true,
      showFollowers: false,
      showFollowing: true,
      showActivity: false,
      appearInSuggestions: false,
    });
  });

  it("mutedSet: feed scope includes every mute, all scope only full mutes", async () => {
    const [a, b, c] = [randomAddress(), randomAddress(), randomAddress()];
    await db.batch([
      db
        .prepare("INSERT INTO mutes (muter, muted, scope, created_at) VALUES (?, ?, 'feed', 1)")
        .bind(a, b),
      db
        .prepare("INSERT INTO mutes (muter, muted, scope, created_at) VALUES (?, ?, 'all', 1)")
        .bind(a, c),
    ]);
    expect(await mutedSet(env, a, "feed")).toEqual(new Set([b, c]));
    expect(await mutedSet(env, a)).toEqual(new Set([c]));
  });
});

describe("recordActivity", () => {
  it("stores once per dedupe key", async () => {
    const actor = randomAddress();
    const input = {
      actor,
      kind: "post" as const,
      ref: { type: "post", id: "p1" },
      payload: { title: "SOL calls" },
      dedupeKey: "post:p1",
    };
    await recordActivity(env, input);
    await recordActivity(env, input);
    const rows = await db.prepare("SELECT actor, kind, ref_id, payload FROM activities").all();
    expect(rows.results).toEqual([
      { actor, kind: "post", ref_id: "p1", payload: '{"title":"SOL calls"}' },
    ]);
  });

  it("skips a wallet with showActivity off, drops invalid input without throwing", async () => {
    const actor = randomAddress();
    await db
      .prepare("INSERT INTO privacy_settings (wallet, show_activity, updated_at) VALUES (?, 0, 1)")
      .bind(actor)
      .run();
    await recordActivity(env, { actor, kind: "post", dedupeKey: "post:p2" });
    // biome-ignore lint/suspicious/noExplicitAny: deliberately bad input
    await recordActivity(env, { actor: "x", kind: "nope", dedupeKey: "" } as any);
    expect(await db.prepare("SELECT COUNT(*) n FROM activities").first("n")).toBe(0);
  });

  it("replaces an oversized payload with {}", async () => {
    const actor = randomAddress();
    await recordActivity(env, {
      actor,
      kind: "achievement",
      payload: { blob: "x".repeat(500) },
      dedupeKey: "big",
    });
    expect(await db.prepare("SELECT payload FROM activities").first("payload")).toBe("{}");
  });
});
