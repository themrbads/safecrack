// social-graph: follow rules, privacy, lists, feed, consumer, suggestions and the nightly job.
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { FOLLOW_CAP, type SafecrackEvent } from "@safecrack/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashToken, SESSION_COOKIE } from "../src/auth/session";
import worker from "../src/index";
import { handleQueue } from "../src/indexer/publish";
import { ulid } from "../src/discussions/posts";
import { addBlock, clearBlockCache } from "../src/safety/blocks";
import { socialConsumer } from "../src/social/consumer";
import { communityFeed, notifier } from "../src/social/deps";
import { clearSuggestionCache, runNightly, socialNightly } from "../src/social/discovery";
import { feedActors, readActivities } from "../src/social/feed";
import { getPrivacy, recordActivity } from "../src/social/graph";
import { api, BASE, randomAddress } from "./helpers";
import { resetSocial } from "./social-helpers";

// biome-ignore lint/suspicious/noExplicitAny: response bodies in tests
type Json = any;
const db = env.DB;
const now = () => Math.floor(Date.now() / 1000);

/** A signed-in wallet: a players row (old enough to skip the new-account limit) + a session. */
async function player(opts: { fresh?: boolean } = {}) {
  const wallet = randomAddress();
  const token = crypto.randomUUID();
  const created = opts.fresh ? now() : now() - 2 * 86_400;
  await db.batch([
    db
      .prepare("INSERT INTO players (wallet, created_at, last_seen) VALUES (?, ?, ?)")
      .bind(wallet, created, created),
    db
      .prepare(
        "INSERT INTO sessions (id, wallet, created_at, expires_at, last_seen) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(await hashToken(token), wallet, now(), now() + 86_400, now()),
  ]);
  return { wallet, cookie: `${SESSION_COOKIE}=${token}` };
}

type P = Awaited<ReturnType<typeof player>>;
const call = (p: P | null, path: string, method = "GET", body?: unknown) =>
  api(`/api/v1${path}`, { method, cookie: p?.cookie, body });
const followP = (a: P, b: P | string) =>
  call(a, `/follows/${typeof b === "string" ? b : b.wallet}`, "POST");

async function counts(wallet: string) {
  return db
    .prepare("SELECT followers, following, requests FROM follow_counts WHERE wallet = ?")
    .bind(wallet)
    .first();
}

async function activity(actor: string, createdAt: number, key = crypto.randomUUID()) {
  await db
    .prepare(
      `INSERT INTO activities (actor, kind, payload, occurred_at, created_at, dedupe_key)
       VALUES (?, 'perfect_ticket', '{}', ?, ?, ?)`,
    )
    .bind(actor, createdAt, createdAt, key)
    .run();
}

beforeEach(async () => {
  await resetSocial();
  clearSuggestionCache();
  await db.prepare("DELETE FROM blocks").run();
  clearBlockCache();
});
afterEach(() => vi.restoreAllMocks());

describe("follow and unfollow", () => {
  it("needs a session", async () => {
    const b = randomAddress();
    expect((await call(null, `/follows/${b}`, "POST")).status).toBe(401);
    expect((await call(null, "/feed")).status).toBe(401);
    expect((await call(null, "/me/privacy")).status).toBe(401);
  });

  it("following twice is one row, one count and one notification", async () => {
    const spy = vi.spyOn(notifier, "notify");
    const [a, b] = [await player(), await player()];
    const r1 = await followP(a, b);
    expect(await r1.json()).toEqual({ state: "following", bell: false });
    const r2 = await followP(a, b);
    expect(await r2.json()).toEqual({ state: "following", bell: false });
    expect(await db.prepare("SELECT COUNT(*) n FROM follows").first("n")).toBe(1);
    expect(await counts(a.wallet)).toEqual({ followers: 0, following: 1, requests: 0 });
    expect(await counts(b.wallet)).toEqual({ followers: 1, following: 0, requests: 0 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]).toMatchObject({
      kind: "new_follower",
      to: b.wallet,
      dedupeKey: `follow:${a.wallet}:${b.wallet}`,
    });
  });

  it("unfollow removes the row and fixes counts; refollow does not notify again", async () => {
    const spy = vi.spyOn(notifier, "notify");
    const [a, b] = [await player(), await player()];
    await followP(a, b);
    const res = await call(a, `/follows/${b.wallet}`, "DELETE");
    expect(await res.json()).toEqual({ state: "none", bell: false });
    expect(await db.prepare("SELECT COUNT(*) n FROM follows").first("n")).toBe(0);
    expect(await counts(a.wallet)).toEqual({ followers: 0, following: 0, requests: 0 });
    expect(await counts(b.wallet)).toEqual({ followers: 0, following: 0, requests: 0 });
    await followP(a, b);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("refuses self-follow, over the cap, and unknown cursor", async () => {
    const a = await player();
    expect((await followP(a, a)).status).toBe(400);
    await db
      .prepare("INSERT INTO follow_counts (wallet, following) VALUES (?, 1000)")
      .bind(a.wallet)
      .run();
    expect((await followP(a, randomAddress())).status).toBe(409);
    expect((await call(a, "/feed?cursor=nope")).status).toBe(400);
  });

  it("rate limits follow actions at 60 an hour", async () => {
    const a = await player();
    for (let i = 0; i < 60; i++) expect((await followP(a, randomAddress())).status).toBe(200);
    const res = await followP(a, randomAddress());
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
  });

  it("a new account with no ticket follows 10 a day", async () => {
    const a = await player({ fresh: true });
    for (let i = 0; i < 10; i++) expect((await followP(a, randomAddress())).status).toBe(200);
    expect((await followP(a, randomAddress())).status).toBe(429);
  });

  it("blocked pair: follow refused as not available, block removes follows both ways", async () => {
    const [a, b] = [await player(), await player()];
    await followP(a, b);
    await followP(b, a);
    // Moderation's real addBlock writes the row, then runs every registered block hook.
    await addBlock(env, a.wallet, b.wallet, 1);
    expect(await db.prepare("SELECT COUNT(*) n FROM follows").first("n")).toBe(0);
    expect(await counts(a.wallet)).toEqual({ followers: 0, following: 0, requests: 0 });
    for (const [x, y] of [
      [a, b],
      [b, a],
    ] as const) {
      const res = await followP(x, y);
      expect(res.status).toBe(404);
      expect(((await res.json()) as Json).error.message).toBe("Not available");
    }
    // Neither side can read the other's lists either; same answer as a missing player.
    expect((await call(b, `/players/${a.wallet}/followers`)).status).toBe(404);
  });

  it("the bell is only for an accepted follow", async () => {
    const [a, b] = [await player(), await player()];
    await followP(a, b);
    const res = await call(a, `/follows/${b.wallet}/bell`, "PUT", { on: true });
    expect(await res.json()).toEqual({ state: "following", bell: true });
  });
});

describe("private accounts", () => {
  it("a follow goes pending, accept makes it active, decline removes it silently", async () => {
    const spy = vi.spyOn(notifier, "notify");
    const [owner, x, y] = [await player(), await player(), await player()];
    await call(owner, "/me/privacy", "PUT", { approveFollowers: true });
    expect(await (await followP(x, owner)).json()).toEqual({ state: "requested", bell: false });
    await followP(y, owner);
    expect(spy.mock.calls[0]?.[1]).toMatchObject({ kind: "follow_request", to: owner.wallet });
    expect(await counts(owner.wallet)).toEqual({ followers: 0, following: 0, requests: 2 });

    // A pending follow sees nothing extra.
    const hidden = (await (await call(x, `/players/${owner.wallet}/followers`)).json()) as Json;
    expect(hidden).toMatchObject({ hidden: true, items: [] });

    const reqs = (await (await call(owner, "/follows/requests")).json()) as Json;
    const idOf = (w: string) => reqs.items.find((r: Json) => r.player.wallet === w).id;
    expect(reqs.items).toHaveLength(2);
    // Someone else can't accept your requests.
    expect(
      await (await call(y, `/follows/requests/${idOf(x.wallet)}/accept`, "POST")).json(),
    ).toEqual({ ok: false });

    await call(owner, `/follows/requests/${idOf(x.wallet)}/accept`, "POST");
    await call(owner, `/follows/requests/${idOf(x.wallet)}/accept`, "POST"); // twice: no double count
    await call(owner, `/follows/requests/${idOf(y.wallet)}/decline`, "POST");
    expect(await counts(owner.wallet)).toEqual({ followers: 1, following: 0, requests: 0 });
    expect(await counts(x.wallet)).toEqual({ followers: 0, following: 1, requests: 0 });
    expect(await (await call(y, `/follows/${owner.wallet}`)).json()).toMatchObject({
      state: "none",
    });
    const list = (await (await call(x, `/players/${owner.wallet}/followers`)).json()) as Json;
    expect(list.hidden).toBe(false);
    expect(list.items).toHaveLength(1);
  });

  it("accepts only one concurrent request when the requester is one follow below the cap", async () => {
    const [requester, a, b] = [await player(), await player(), await player()];
    const requests = await Promise.all(
      [a, b].map(async (owner) => {
        await call(owner, "/me/privacy", "PUT", { approveFollowers: true });
        expect((await followP(requester, owner)).status).toBe(200);
        const { items } = (await (await call(owner, "/follows/requests")).json()) as Json;
        return { owner, id: items[0].id };
      }),
    );
    await db
      .prepare("UPDATE follow_counts SET following = ? WHERE wallet = ?")
      .bind(FOLLOW_CAP - 1, requester.wallet)
      .run();

    const responses = await Promise.all(
      requests.map(({ owner, id }) => call(owner, `/follows/requests/${id}/accept`, "POST")),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await counts(requester.wallet)).toMatchObject({ following: FOLLOW_CAP });
    for (const [index, { owner }] of requests.entries()) {
      const accepted = responses[index]?.status === 200;
      expect(await counts(owner.wallet)).toEqual({
        followers: accepted ? 1 : 0,
        following: 0,
        requests: accepted ? 0 : 1,
      });
    }
  });

  it("enforces the cap when a direct follow races a request acceptance", async () => {
    const [requester, privateOwner, publicOwner] = [await player(), await player(), await player()];
    await call(privateOwner, "/me/privacy", "PUT", { approveFollowers: true });
    await followP(requester, privateOwner);
    const { items } = (await (await call(privateOwner, "/follows/requests")).json()) as Json;
    await db
      .prepare("UPDATE follow_counts SET following = ? WHERE wallet = ?")
      .bind(FOLLOW_CAP - 1, requester.wallet)
      .run();

    const [direct, accepted] = await Promise.all([
      followP(requester, publicOwner),
      call(privateOwner, `/follows/requests/${items[0].id}/accept`, "POST"),
    ]);
    expect([direct.status, accepted.status].sort()).toEqual([200, 409]);
    expect(await counts(requester.wallet)).toMatchObject({ following: FOLLOW_CAP });
    expect(await counts(publicOwner.wallet)).toEqual(
      direct.ok ? { followers: 1, following: 0, requests: 0 } : null,
    );
    expect(await counts(privateOwner.wallet)).toEqual({
      followers: accepted.ok ? 1 : 0,
      following: 0,
      requests: accepted.ok ? 0 : 1,
    });
  });
});

describe("lists", () => {
  it("pages 30 at a time newest first with you-follow flags", async () => {
    const [t, v] = [await player(), await player()];
    const followers = Array.from({ length: 35 }, () => randomAddress());
    await db.batch(
      followers.map((f, i) =>
        db
          .prepare(
            "INSERT INTO follows (follower, followee, status, created_at) VALUES (?, ?, 'active', ?)",
          )
          .bind(f, t.wallet, 1000 + i),
      ),
    );
    await db
      .prepare("INSERT INTO follow_counts (wallet, followers) VALUES (?, 35)")
      .bind(t.wallet)
      .run();
    await followP(v, followers[34] as string);
    const p1 = (await (await call(v, `/players/${t.wallet}/followers`)).json()) as Json;
    expect(p1.count).toBe(35);
    expect(p1.items).toHaveLength(30);
    expect(p1.items[0].player.wallet).toBe(followers[34]);
    expect(p1.items[0].you).toBe("following");
    expect(p1.items[1].you).toBe("none");
    const p2 = (await (
      await call(v, `/players/${t.wallet}/followers?cursor=${p1.nextCursor}`)
    ).json()) as Json;
    expect(p2.items).toHaveLength(5);
    expect(p2.nextCursor).toBeNull();
  });

  it("a hidden wallet is followed by handle and never shown in a list", async () => {
    const [t, v] = [await player(), await player()];
    const handle = `hid${Math.floor(Math.random() * 1e6)}`;
    await db
      .prepare(
        `INSERT INTO profiles (wallet, handle, wallet_visibility, created_at, updated_at)
         VALUES (?, ?, 'hidden', 1, 1)`,
      )
      .bind(t.wallet, handle)
      .run();
    expect((await followP(v, t.wallet)).status).toBe(404);
    expect(await (await followP(v, handle)).json()).toEqual({ state: "following", bell: false });
    const list = await (await call(null, `/players/${v.wallet}/following`)).text();
    expect(list).not.toContain(t.wallet);
    expect(JSON.parse(list).items[0].player.handle).toBe(handle);
    expect(JSON.parse(list).items[0].target).toBe(handle);
  });

  it("a hidden list returns the count only, the owner still sees it", async () => {
    const [t, f, v] = [await player(), await player(), await player()];
    await followP(f, t);
    await call(t, "/me/privacy", "PUT", { showFollowers: false });
    const res = (await (await call(v, `/players/${t.wallet}/followers`)).json()) as Json;
    expect(res).toEqual({ items: [], nextCursor: null, count: 1, hidden: true });
    const own = (await (await call(t, `/players/${t.wallet}/followers`)).json()) as Json;
    expect(own.items).toHaveLength(1);
    const chip = (await (await call(null, `/players/${t.wallet}/social`)).json()) as Json;
    expect(chip).toMatchObject({ followers: 1, following: 0, state: "none" });
  });
});

describe("feed", () => {
  it("shows followed players, drops muted, blocked and anything older than 72 h", async () => {
    const v = await player();
    const [ok, muted, blocked, old] = [
      await player(),
      await player(),
      await player(),
      await player(),
    ];
    for (const p of [ok, muted, blocked, old]) await followP(v, p);
    await call(v, `/mutes/${muted.wallet}`, "POST", { scope: "feed" });
    await db
      .prepare("INSERT INTO blocks (blocker, blocked, created_at) VALUES (?, ?, 1)")
      .bind(blocked.wallet, v.wallet)
      .run();
    clearBlockCache(); // blockedSet is cached per isolate; this row bypassed addBlock
    await activity(ok.wallet, now() - 60);
    await activity(muted.wallet, now() - 60);
    await activity(blocked.wallet, now() - 60);
    await activity(old.wallet, now() - 73 * 3600);
    const res = await call(v, "/feed");
    const body = (await res.json()) as Json;
    expect(body.items.map((i: Json) => i.actor.wallet)).toEqual([ok.wallet]);
    // Recomputing the same visible content still answers 304.
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const etag = res.headers.get("etag") as string;
    const again = await api("/api/v1/feed", {
      cookie: v.cookie,
      headers: { "if-none-match": etag },
    });
    expect(again.status).toBe(304);
  });

  it("rechecks wallet and activity privacy after a previously public feed response", async () => {
    const viewer = await player();
    const author = await player();
    await followP(viewer, author);
    const ticket = randomAddress();
    const ts = now() - 100;
    await db.batch([
      db
        .prepare(
          "INSERT INTO profiles (wallet, handle, wallet_visibility, created_at, updated_at) VALUES (?, 'mask', 'public', 1, 1)",
        )
        .bind(author.wallet),
      db
        .prepare(
          `INSERT INTO activities (actor, kind, ref_type, ref_id, payload, occurred_at, created_at, dedupe_key)
         VALUES (?, 'big_win', 'ticket', ?, '{"amount":"90000000"}', ?, ?, 'win')`,
        )
        .bind(author.wallet, ticket, ts, ts),
      db
        .prepare(
          `INSERT INTO activities (actor, kind, payload, occurred_at, created_at, dedupe_key)
         VALUES (?, 'achievement', '{}', ?, ?, 'achievement')`,
        )
        .bind(author.wallet, ts, ts),
    ]);
    const first = await call(viewer, "/feed");
    const oldEtag = first.headers.get("etag") as string;
    expect(await first.text()).toContain(ticket);
    await db
      .prepare("UPDATE profiles SET wallet_visibility = 'hidden' WHERE wallet = ?")
      .bind(author.wallet)
      .run();
    const hidden = await api("/api/v1/feed", {
      cookie: viewer.cookie,
      headers: { "if-none-match": oldEtag },
    });
    expect(hidden.status).toBe(200);
    const body = (await hidden.json()) as Json;
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      kind: "achievement",
      actor: { handle: "mask", wallet: null },
    });
    expect(JSON.stringify(body)).not.toContain(author.wallet);
    expect(JSON.stringify(body)).not.toContain(ticket);
    expect(JSON.stringify(body)).not.toContain("90000000");

    // Mutate D1 directly, as if the setting changed in a different isolate.
    await getPrivacy(env, author.wallet);
    await db
      .prepare("INSERT INTO privacy_settings (wallet, show_activity, updated_at) VALUES (?, 0, 1)")
      .bind(author.wallet)
      .run();
    await recordActivity(env, { actor: author.wallet, kind: "achievement", dedupeKey: "late" });
    expect(
      await db.prepare("SELECT COUNT(*) AS n FROM activities WHERE dedupe_key = 'late'").first("n"),
    ).toBe(0);
    expect(await (await call(viewer, "/feed")).json()).toMatchObject({
      items: [],
      nextCursor: null,
    });
  });

  it("reads under 300 rows for a viewer following 200 players with 2 activities a day", async () => {
    const viewer = randomAddress();
    const actors = Array.from({ length: 200 }, () => randomAddress());
    await db.batch(
      actors.map((a, i) =>
        db
          .prepare(
            "INSERT INTO follows (follower, followee, status, created_at) VALUES (?, ?, 'active', ?)",
          )
          .bind(viewer, a, i),
      ),
    );
    // 3 days of activity, 2 a day each, spread evenly and written in time order.
    const t0 = now() - 3 * 86_400;
    const rows: [string, number][] = [];
    for (let k = 0; k < 6; k++) {
      for (const [i, a] of actors.entries()) {
        rows.push([a, t0 + k * 43_200 + Math.floor((i * 43_200) / 200)]);
      }
    }
    rows.sort((x, y) => x[1] - y[1]);
    for (let i = 0; i < rows.length; i += 100) {
      await db.batch(
        rows.slice(i, i + 100).map(([a, t], j) =>
          db
            .prepare(
              `INSERT INTO activities (actor, kind, payload, occurred_at, created_at, dedupe_key)
               VALUES (?, 'achievement', '{}', ?, ?, ?)`,
            )
            .bind(a, t, t, `k${i + j}`),
        ),
      );
    }
    const actorsNow = await feedActors(env, viewer);
    expect(actorsNow).toHaveLength(200);
    const page1 = await readActivities(env, actorsNow, undefined);
    expect(page1.rows).toHaveLength(30);
    expect(page1.rowsRead).toBeLessThan(300);
    // Newest first, and page 2 continues below page 1.
    const ids = page1.rows.map((r) => r.id);
    expect([...ids].sort((x, y) => y - x)).toEqual(ids);
    const { decodeCursor } = await import("../src/social/feed");
    const page2 = await readActivities(
      env,
      actorsNow,
      decodeCursor(page1.nextCursor as string) ?? undefined,
    );
    expect(page2.rows).toHaveLength(30);
    expect(Math.max(...page2.rows.map((r) => r.id))).toBeLessThan(Math.min(...ids));
    expect(page2.rowsRead).toBeLessThan(300);
  });

  it("a busy window switches to per-actor seeks and stays bounded", async () => {
    const viewer = randomAddress();
    const actors = Array.from({ length: 50 }, () => randomAddress());
    await db.batch(
      actors.map((a, i) =>
        db
          .prepare(
            "INSERT INTO follows (follower, followee, status, created_at) VALUES (?, ?, 'active', ?)",
          )
          .bind(viewer, a, i),
      ),
    );
    // One row each from 40 followed players, then 1,000 newer rows from strangers.
    const t = now() - 3600;
    const mine = actors.slice(0, 40).map((a, i) => [a, t + i] as const);
    const noise = Array.from({ length: 1000 }, (_, i) => [randomAddress(), t + 100 + i] as const);
    const all = [...mine, ...noise];
    for (let i = 0; i < all.length; i += 100) {
      await db.batch(
        all.slice(i, i + 100).map(([a, ts], j) =>
          db
            .prepare(
              `INSERT INTO activities (actor, kind, payload, occurred_at, created_at, dedupe_key)
               VALUES (?, 'achievement', '{}', ?, ?, ?)`,
            )
            .bind(a, ts, ts, `n${i + j}`),
        ),
      );
    }
    const page = await readActivities(env, await feedActors(env, viewer), undefined);
    expect(page.rows).toHaveLength(30);
    expect(page.rows.every((r) => actors.includes(r.actor))).toBe(true);
    expect(page.plans.some((p) => p.startsWith("seek"))).toBe(true);
    expect(page.rowsRead).toBeLessThan(300);
  });

  it("community feed asks communities, then discussions with the busiest communities first", async () => {
    const [v, f1, f2] = [await player(), await player(), await player()];
    await followP(v, f1);
    await followP(v, f2);
    vi.spyOn(communityFeed, "communityIdsOf").mockResolvedValue(
      new Map([
        [f1.wallet, ["c1", "c2"]],
        [f2.wallet, ["c2"]],
      ]),
    );
    const posts = vi.spyOn(communityFeed, "scopedRecentPosts").mockResolvedValue({
      items: [{ id: "p1", scope: "community:c2" }] as never,
      nextCursor: null,
    });
    const body = (await (await call(v, "/feed/communities")).json()) as Json;
    expect(posts.mock.calls[0]?.[1]).toMatchObject({
      scopes: ["community:c2", "community:c1"],
      viewer: v.wallet,
    });
    expect(body).toEqual({ items: [{ id: "p1", scope: "community:c2" }], nextCursor: null });
  });

  it("community feed is empty without followed members, and the real reverse lookup runs", async () => {
    const v = await player();
    expect(await (await call(v, "/feed/communities")).json()).toEqual({
      items: [],
      nextCursor: null,
    });
    const f = await player();
    await followP(v, f);
    expect(await (await call(v, "/feed/communities")).json()).toEqual({
      items: [],
      nextCursor: null,
    });
  });
});

describe("community feed with the real discussions API", () => {
  it("serves followed members' community posts, not held ones, and honours blocks", async () => {
    const [v, f] = [await player(), await player()];
    await followP(v, f);
    const cid = `c${crypto.randomUUID().slice(0, 8)}`;
    const t = now();
    await db.batch([
      db
        .prepare(
          `INSERT INTO communities (id, slug, name, visibility, owner, created_at, updated_at, last_active_at)
           VALUES (?1, ?1, ?1, 'public', ?2, ?3, ?3, ?3)`,
        )
        .bind(cid, f.wallet, t),
      db
        .prepare(
          `INSERT INTO community_members (community_id, wallet, role, status, joined_at, updated_at)
           VALUES (?1, ?2, 'member', 'active', ?3, ?3)`,
        )
        .bind(cid, f.wallet, t),
    ]);
    const post = (author: string, held: number) => {
      const id = ulid(Date.now());
      return db
        .prepare(
          `INSERT INTO posts (id, author, scope_kind, scope_id, root_id, body, created_at, held)
           VALUES (?1, ?2, 'community', ?3, ?1, 'gm', ?4, ?5)`,
        )
        .bind(id, author, cid, t, held)
        .run()
        .then(() => id);
    };
    const shown = await post(f.wallet, 0);
    await post(f.wallet, 1);
    const body = (await (await call(v, "/feed/communities")).json()) as Json;
    expect(body.items.map((i: Json) => i.id)).toEqual([shown]);

    // A block between the viewer and the author hides the post in this feed too.
    await addBlock(env, v.wallet, f.wallet, t);
    const after = (await (await call(v, "/feed/communities")).json()) as Json;
    expect(after.items).toEqual([]);
  });
});

describe("activity from the events queue", () => {
  const ev = (over: Partial<SafecrackEvent> & Pick<SafecrackEvent, "type" | "data">) =>
    ({
      id: `sig${Math.random()}:0:${over.type}`,
      version: 1,
      occurredAt: new Date().toISOString(),
      source: "chain",
      ...over,
    }) as SafecrackEvent;

  it("a replayed batch adds nothing; a perfect ticket shows once; hidden activity is skipped", async () => {
    const [a, b, hidden] = [randomAddress(), randomAddress(), randomAddress()];
    await db
      .prepare("INSERT INTO privacy_settings (wallet, show_activity, updated_at) VALUES (?, 0, 1)")
      .bind(hidden)
      .run();
    const pool = randomAddress();
    const ticket = randomAddress();
    const base = { pool, roundId: "7", ticket };
    const events = [
      ev({ type: "PrizeClaimed", data: { ...base, owner: a, amount: "80000000" } }),
      ev({ type: "WinnerIdentified", data: { ...base, owner: a, score: 5 } }),
      ev({
        type: "PrizeClaimed",
        data: { ...base, ticket: randomAddress(), owner: b, amount: "60000000" },
      }),
      ev({
        type: "PrizeClaimed",
        data: { ...base, ticket: randomAddress(), owner: b, amount: "5000000" },
      }),
      ev({ type: "AchievementUnlocked", data: { user: hidden, achievementId: "first_vault" } }),
    ];
    await socialConsumer(events, env);
    await socialConsumer(events, env);
    const rows = await db.prepare("SELECT actor, kind FROM activities ORDER BY id").all();
    expect(rows.results).toEqual([
      { actor: a, kind: "perfect_ticket" },
      { actor: b, kind: "big_win" },
    ]);
  });

  it("is registered on the queue", async () => {
    const actor = randomAddress();
    const event = ev({ type: "AchievementUnlocked", data: { user: actor, achievementId: "x" } });
    const msg = { body: { events: [event] }, ack: vi.fn(), retry: vi.fn(), attempts: 1 };
    await handleQueue({ messages: [msg] } as unknown as MessageBatch<{ events: unknown[] }>, env);
    expect(msg.ack).toHaveBeenCalled();
    expect(
      await db.prepare("SELECT kind FROM activities WHERE actor = ?").bind(actor).first("kind"),
    ).toBe("achievement");
  });

  it("turning activity off deletes what's stored", async () => {
    const p = await player();
    await activity(p.wallet, now());
    await call(p, "/me/privacy", "PUT", { showActivity: false });
    expect(await db.prepare("SELECT COUNT(*) n FROM activities").first("n")).toBe(0);
    expect(await (await call(p, "/me/privacy")).json()).toMatchObject({ showActivity: false });
  });
});

describe("discovery, suggestions and the nightly job", () => {
  it("suggests friends of friends, excluding followed, blocked and opted-out", async () => {
    const v = await player();
    const [f1, f2] = [await player(), await player()];
    const [popular, followed, blockedW, optedOut] = [
      randomAddress(),
      randomAddress(),
      randomAddress(),
      randomAddress(),
    ];
    await followP(v, f1);
    await followP(v, f2);
    await followP(v, followed);
    const edges: [string, string][] = [];
    for (const f of [f1.wallet, f2.wallet]) {
      for (const t of [popular, followed, blockedW, optedOut]) edges.push([f, t]);
    }
    const lone = randomAddress();
    edges.push([f1.wallet, lone]);
    await db.batch(
      edges.map(([a, b]) =>
        db
          .prepare(
            "INSERT INTO follows (follower, followee, status, created_at) VALUES (?, ?, 'active', 1)",
          )
          .bind(a, b),
      ),
    );
    await db.batch([
      db
        .prepare("INSERT INTO blocks (blocker, blocked, created_at) VALUES (?, ?, 1)")
        .bind(blockedW, v.wallet),
      db
        .prepare(
          "INSERT INTO privacy_settings (wallet, appear_in_suggestions, updated_at) VALUES (?, 0, 1)",
        )
        .bind(optedOut),
    ]);
    clearBlockCache();
    const body = (await (await call(v, "/discover/suggested")).json()) as Json;
    expect(body.items.map((s: Json) => s.player.wallet)).toEqual([popular, lone]);
    expect(body.items[0].shared).toBe(2);

    await db.batch([
      db
        .prepare("INSERT INTO blocks (blocker, blocked, created_at) VALUES (?, ?, 1)")
        .bind(popular, v.wallet),
      db
        .prepare(
          "INSERT INTO privacy_settings (wallet, appear_in_suggestions, updated_at) VALUES (?, 0, 1)",
        )
        .bind(lone),
    ]);
    clearBlockCache();
    expect(await (await call(v, "/discover/suggested")).json()).toEqual({ items: [] });
  });

  it("recount fixes drifted counts, discovery ranks by followers gained", async () => {
    const [a, b, c] = [randomAddress(), randomAddress(), randomAddress()];
    const t = now();
    await db.batch([
      ...[
        [a, b],
        [c, b],
        [b, a],
      ].map(([x, y]) =>
        db
          .prepare(
            "INSERT INTO follows (follower, followee, status, created_at) VALUES (?, ?, 'active', ?)",
          )
          .bind(x, y, t - 100),
      ),
      db
        .prepare("INSERT INTO follow_counts (wallet, followers, following) VALUES (?, 9, 9)")
        .bind(a),
      db
        .prepare("INSERT INTO follow_counts (wallet, followers, following) VALUES (?, 3, 3)")
        .bind(c),
      db
        .prepare("INSERT INTO follow_counts (wallet, followers) VALUES (?, 4)")
        .bind(randomAddress()),
    ]);
    // Two players with enough calls (indexer tickets, 5 calls each).
    await db.batch(
      [a, a, a, a, b, b, b, b].map((owner) =>
        db
          .prepare(
            "INSERT INTO tickets (address, round, pool, owner, outcome) VALUES (?, 'r', 'p', ?, 'lost')",
          )
          .bind(randomAddress(), owner),
      ),
    );
    await runNightly(db, t);
    const recount = await db
      .prepare(
        `SELECT COUNT(*) n FROM follow_counts fc WHERE followers != (SELECT COUNT(*) FROM follows
           WHERE followee = fc.wallet AND status = 'active')
         OR following != (SELECT COUNT(*) FROM follows WHERE follower = fc.wallet AND status = 'active')`,
      )
      .first("n");
    expect(recount).toBe(0);
    const list = await db
      .prepare("SELECT rank, wallet, gained_7d FROM player_discovery ORDER BY rank")
      .all();
    expect(list.results).toEqual([
      { rank: 1, wallet: b, gained_7d: 2 },
      { rank: 2, wallet: a, gained_7d: 1 },
    ]);
    const pub = (await (await call(null, "/discover/players")).json()) as Json;
    expect(pub.items.map((i: Json) => i.player.wallet)).toEqual([b, a]);
    await db.prepare("DELETE FROM tickets").run();
  });

  it("omits a discovery snapshot entry as soon as the player hides their wallet", async () => {
    const wallet = randomAddress();
    await db
      .prepare(
        "INSERT INTO player_discovery (rank, wallet, followers, gained_7d, calls, accuracy, built_at) VALUES (1, ?, 3, 2, 50, 0.8, 1)",
      )
      .bind(wallet)
      .run();
    expect(await (await call(null, "/discover/players")).json()).toMatchObject({
      items: [{ player: { wallet } }],
    });
    await db
      .prepare(
        "INSERT INTO profiles (wallet, handle, wallet_visibility, created_at, updated_at) VALUES (?, 'discoverymask', 'hidden', 1, 1)",
      )
      .bind(wallet)
      .run();
    expect(await (await call(null, "/discover/players")).json()).toEqual({ items: [] });
  });

  it("the job runs once a night, at 03:00 UTC", async () => {
    const at = Date.UTC(2026, 11, 5, 3, 1);
    const ctx = createExecutionContext();
    await socialNightly.run(env, ctx, Date.UTC(2026, 11, 5, 2, 59));
    expect(await db.prepare("SELECT value FROM social_state").first("value")).toBeNull();
    await socialNightly.run(env, ctx, at);
    const first = await db.prepare("SELECT value FROM social_state").first("value");
    expect(first).toBe(at / 1000);
    await socialNightly.run(env, ctx, at + 60_000);
    expect(await db.prepare("SELECT value FROM social_state").first("value")).toBe(first);
  });
});

describe("flag", () => {
  it("skips queue and nightly writes when the feature is off", async () => {
    const off = { ...env, FEATURE_SOCIAL_GRAPH: "off" };
    const events: SafecrackEvent[] = [
      {
        id: "sig:0:AchievementUnlocked",
        type: "AchievementUnlocked",
        version: 1,
        occurredAt: new Date().toISOString(),
        source: "chain",
        data: { user: randomAddress(), achievementId: "first_vault" },
      },
    ];
    await socialConsumer(events, off);
    await socialNightly.run(off, createExecutionContext(), Date.UTC(2026, 11, 5, 3, 1));
    expect(await db.prepare("SELECT COUNT(*) AS n FROM activities").first("n")).toBe(0);
    expect(await db.prepare("SELECT value FROM social_state").first("value")).toBeNull();
  });

  it("FEATURE_SOCIAL_GRAPH off answers 404 on every social route", async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(`${BASE}/api/v1/discover/players`) as Parameters<typeof worker.fetch>[0],
      { ...env, FEATURE_SOCIAL_GRAPH: "off" },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(404);
  });
});
