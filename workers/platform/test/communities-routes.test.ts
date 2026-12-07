// Communities API: create limits, membership, roles, invites, events, announcements, discovery,
// stats and the leaderboard feeder, plus the failure paths (double submit, expired invite,
// banned user, flag off).
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { boardEngine } from "../src/communities/deps";
import { acceptGuidelines, contentAdapter } from "../src/safety";
import { communitiesJob } from "../src/communities";
import { memberRef } from "../src/communities/refs";
import { skeleton } from "@safecrack/shared/communities";
import {
  NOTIFY_PER_TICK,
  runAnnouncementFanout,
  runEventReminders,
  setRsvp,
} from "../src/communities/events";
import { resetAccessCache } from "../src/communities/policy";
import { BOARD_DAILY_CAP, runBoardFeeder, runStatsRollup } from "../src/communities/stats";
import { api, errorOf, newWallet, randomAddress, signText } from "./helpers";
import { lb } from "./leaderboards-helpers";

// biome-ignore lint/suspicious/noExplicitAny: response bodies in tests
type Json = any;

const nowSecs = () => Math.floor(Date.now() / 1000);
let ip = 0;

async function signIn(opts: { old?: boolean; ticket?: boolean } = {}) {
  const w = await newWallet();
  const n = (await (await api("/api/v1/auth/nonce", { body: { address: w.address } })).json()) as {
    message: string;
  };
  const res = await api("/api/v1/auth/verify", {
    body: { address: w.address, message: n.message, signature: await signText(w, n.message) },
    headers: { "cf-connecting-ip": `10.9.0.${++ip}` },
  });
  expect(res.status).toBe(200);
  await acceptGuidelines(env, w.address);
  if (opts.old) {
    await env.DB.prepare("UPDATE players SET created_at = ?2 WHERE wallet = ?1")
      .bind(w.address, nowSecs() - 3 * 86_400)
      .run();
  }
  if (opts.ticket) {
    await env.DB.prepare(
      "INSERT INTO tickets (address, round, pool, owner) VALUES (?1, 'r', 'p', ?2)",
    )
      .bind(randomAddress(), w.address)
      .run();
  }
  return { wallet: w.address, cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "" };
}
type User = Awaited<ReturnType<typeof signIn>>;

const creator = () => signIn({ old: true, ticket: true });
const call = (user: User | null, method: string, path: string, body?: unknown) =>
  api(`/api/v1${path}`, { method, body, cookie: user?.cookie });

let seq = 0;
const uniq = (p: string) => `${p}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

async function makeCommunity(owner: User, extra: Json = {}) {
  const slug = uniq("tc");
  const res = await call(owner, "POST", "/communities", {
    slug,
    name: `Test crew ${slug}`,
    ...extra,
  });
  expect(res.status).toBe(201);
  const c = ((await res.json()) as Json).community;
  return { ...c, slug } as { id: string; slug: string };
}

beforeEach(() => resetAccessCache());

describe("seed", () => {
  it("has the ten starter communities, and re-running the seed changes nothing", async () => {
    const count = () =>
      env.DB.prepare("SELECT COUNT(*) AS n FROM communities WHERE kind = 'starter'").first<{
        n: number;
      }>();
    expect((await count())?.n).toBe(10);
    const sql = (env.TEST_MIGRATIONS as { name: string; queries: string[] }[]).find((m) =>
      m.name.startsWith("0017"),
    );
    const inserts = (sql?.queries ?? []).filter((q) =>
      q.includes("INSERT OR IGNORE INTO communities"),
    );
    expect(inserts.length).toBeGreaterThan(0);
    for (const q of inserts) await env.DB.exec(q.replace(/\s*\n\s*/g, " "));
    expect((await count())?.n).toBe(10);
  });

  it("serves a starter page to a signed-out visitor", async () => {
    const res = await call(null, "GET", "/communities/sol");
    expect(res.status).toBe(200);
    const page = ((await res.json()) as Json).community;
    expect(page.name).toBe("SOL Community");
    expect(page.owner).toBeNull();
    expect(page.assetRoomId).not.toBeNull();
  });
});

describe("create", () => {
  it("needs a session", async () => {
    const res = await call(null, "POST", "/communities", { slug: "nope-x", name: "Nope crew" });
    expect(res.status).toBe(401);
  });

  it("refuses a new account (24 h) and one with no ticket", async () => {
    const fresh = await signIn({ ticket: true });
    const young = await call(fresh, "POST", "/communities", {
      slug: uniq("yy"),
      name: "Young crew",
    });
    expect(young.status).toBe(403);
    expect((await errorOf(young)).message).toContain("24 hours");
    const noTicket = await signIn({ old: true });
    const res = await call(noTicket, "POST", "/communities", {
      slug: uniq("nt"),
      name: "No ticket",
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as Json).error.details.problem).toBe("ticket");
  });

  it("allows one a day and three in total", async () => {
    const owner = await creator();
    await makeCommunity(owner);
    const again = await call(owner, "POST", "/communities", {
      slug: uniq("d2"),
      name: "Second one",
    });
    expect(again.status).toBe(403);
    expect((await res(again)).error.details.problem).toBe("daily");
    // Age the first one so the daily limit clears, then fill the three-owned cap.
    await env.DB.prepare("UPDATE communities SET created_at = created_at - 90000 WHERE owner = ?1")
      .bind(owner.wallet)
      .run();
    await makeCommunity(owner);
    await env.DB.prepare("UPDATE communities SET created_at = created_at - 90000 WHERE owner = ?1")
      .bind(owner.wallet)
      .run();
    await makeCommunity(owner);
    await env.DB.prepare("UPDATE communities SET created_at = created_at - 90000 WHERE owner = ?1")
      .bind(owner.wallet)
      .run();
    const fourth = await call(owner, "POST", "/communities", {
      slug: uniq("d4"),
      name: "Fourth one",
    });
    expect((await res(fourth)).error.details.problem).toBe("owned");
  });

  it("refuses reserved, look-alike and taken names", async () => {
    const owner = await creator();
    for (const slug of ["admin", "safecrack-official"]) {
      const r = await call(owner, "POST", "/communities", { slug, name: "Some crew" });
      expect(r.status, slug).toBe(400);
    }
    // "s0l" folds to the same key as the seeded "sol".
    const alike = await call(owner, "POST", "/communities", { slug: "s0l", name: "Look alike" });
    expect(alike.status).toBe(409);
    const c = await makeCommunity(owner);
    const owner2 = await creator();
    const dupe = await call(owner2, "POST", "/communities", { slug: c.slug, name: "Same slug" });
    expect(dupe.status).toBe(409);
  });

  it("makes the creator the owner with member_count 1", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const page = ((await (await call(owner, "GET", `/communities/${c.slug}`)).json()) as Json)
      .community;
    expect(page.memberCount).toBe(1);
    expect(page.me.role).toBe("owner");
    expect(page.can).toContain("edit_settings");
  });
});

async function res(r: Response): Promise<Json> {
  return r.json();
}

async function recount(id: string) {
  const r = await env.DB.prepare(
    `SELECT member_count, pending_count,
       (SELECT COUNT(*) FROM community_members WHERE community_id = ?1 AND status = 'active') AS a,
       (SELECT COUNT(*) FROM community_members WHERE community_id = ?1 AND status = 'pending') AS p
     FROM communities WHERE id = ?1`,
  )
    .bind(id)
    .first<{ member_count: number; pending_count: number; a: number; p: number }>();
  return r as { member_count: number; pending_count: number; a: number; p: number };
}

describe("join and leave", () => {
  it("is idempotent and the counters match a recount", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const p = await signIn();
    const first = await call(p, "POST", `/communities/${c.slug}/join`, {});
    expect(first.status).toBe(200);
    await call(p, "POST", `/communities/${c.slug}/join`, {});
    await Promise.all([
      call(p, "POST", `/communities/${c.slug}/join`, {}),
      call(p, "POST", `/communities/${c.slug}/join`, {}),
    ]);
    let r = await recount(c.id);
    expect(r.member_count).toBe(2);
    expect(r.member_count).toBe(r.a);
    await call(p, "POST", `/communities/${c.slug}/leave`);
    await call(p, "POST", `/communities/${c.slug}/leave`);
    r = await recount(c.id);
    expect(r.member_count).toBe(1);
    expect(r.member_count).toBe(r.a);
  });

  it("the owner can't leave", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    expect(
      (await call(owner, "POST", `/communities/${c.slug}/leave`)).status,
    ).toBeGreaterThanOrEqual(400);
  });

  it("asks for the current rules version when a community has rules", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner, { rules: ["Be kind."] });
    const p = await signIn();
    const blocked = await call(p, "POST", `/communities/${c.slug}/join`, {});
    expect(blocked.status).toBe(409);
    expect((await res(blocked)).error.details.problem).toBe("rules");
    const ok = await call(p, "POST", `/communities/${c.slug}/join`, { rulesVersion: 1 });
    expect(ok.status).toBe(200);
  });

  it("request mode queues, then the team accepts by ref", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner, { joinMode: "request" });
    const p = await signIn({ ticket: true });
    const j = await call(p, "POST", `/communities/${c.slug}/join`, {});
    expect((await res(j)).status).toBe("pending");
    expect((await recount(c.id)).pending_count).toBe(1);
    // Not a team member: refused.
    expect((await call(p, "GET", `/communities/${c.slug}/requests`)).status).toBe(403);
    const list = await res(await call(owner, "GET", `/communities/${c.slug}/requests`));
    expect(list.requests).toHaveLength(1);
    const ref = list.requests[0].ref as string;
    expect(ref).toMatch(/^m_[A-Za-z0-9_-]+$/);
    expect(list.requests[0].card.wallet).toBe(p.wallet);
    const done = await call(owner, "POST", `/communities/${c.slug}/requests`, {
      wallets: [ref],
      action: "accept",
    });
    expect(done.status).toBe(200);
    const r = await recount(c.id);
    expect(r).toMatchObject({ member_count: 2, a: 2, pending_count: 0, p: 0 });
  });

  it("invite-only needs a valid code; expired, used-up and banned are refused", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner, { joinMode: "invite" });
    const p = await signIn();
    expect((await call(p, "POST", `/communities/${c.slug}/join`, {})).status).toBe(403);

    const inv = (
      await res(await call(owner, "POST", `/communities/${c.slug}/invites`, { maxUses: 1 }))
    ).invite;
    expect(
      (await call(p, "POST", `/communities/${c.slug}/join`, { invite: inv.code })).status,
    ).toBe(200);
    const q = await signIn();
    const used = await call(q, "POST", `/communities/${c.slug}/join`, { invite: inv.code });
    expect(used.status).toBe(400);

    const old = (await res(await call(owner, "POST", `/communities/${c.slug}/invites`, {}))).invite;
    await env.DB.prepare("UPDATE community_invites SET expires_at = ?2 WHERE code = ?1")
      .bind(old.code, nowSecs() - 10)
      .run();
    expect(
      (await call(q, "POST", `/communities/${c.slug}/join`, { invite: old.code })).status,
    ).toBe(400);

    // Ban the first joiner, then a fresh code still can't bring them back.
    const members = await res(await call(owner, "GET", `/communities/${c.slug}/members`));
    const ref = members.members.find((m: Json) => m.role === "member").ref;
    expect((await call(owner, "POST", `/communities/${c.slug}/bans`, { wallet: ref })).status).toBe(
      200,
    );
    const fresh = (await res(await call(owner, "POST", `/communities/${c.slug}/invites`, {})))
      .invite;
    const back = await call(p, "POST", `/communities/${c.slug}/join`, { invite: fresh.code });
    expect(back.status).toBe(404);
    expect(await recount(c.id)).toMatchObject({ member_count: 1, a: 1 });
  });
});

describe("privacy", () => {
  it("a private community shows outsiders only the card", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner, {
      visibility: "private",
      joinMode: "request",
      rules: ["Hi."],
    });
    const out = await signIn();
    const page = (await res(await call(out, "GET", `/communities/${c.slug}`))).community;
    expect(page.restricted).toBe(true);
    expect(page.rules).toBeDefined();
    expect(page.stats).toBeNull();
    expect(page.owner).toBeNull();
    for (const sub of ["members", "events", "announcements"]) {
      expect((await call(out, "GET", `/communities/${c.slug}/${sub}`)).status, sub).toBe(404);
    }
    expect((await call(null, "GET", `/communities/${c.slug}/members`)).status).toBe(404);
    expect((await call(owner, "GET", `/communities/${c.slug}/members`)).status).toBe(200);
  });

  it("members who hid themselves from suggestions are left out for non-team viewers", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const p = await signIn();
    await call(p, "POST", `/communities/${c.slug}/join`, {});
    await env.DB.prepare(
      `INSERT INTO privacy_settings (wallet, appear_in_suggestions, updated_at) VALUES (?1, 0, 1)
       ON CONFLICT (wallet) DO UPDATE SET appear_in_suggestions = 0`,
    )
      .bind(p.wallet)
      .run();
    const other = await signIn();
    const seen = await res(await call(other, "GET", `/communities/${c.slug}/members`));
    expect(seen.members).toHaveLength(1);
    expect(seen.members[0].ref).toBeUndefined();
    const team = await res(await call(owner, "GET", `/communities/${c.slug}/members`));
    expect(team.members).toHaveLength(2);
  });
});

describe("roles", () => {
  it("follows the matrix; nobody demotes the owner; transfer needs an accept", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const a = await signIn();
    const m = await signIn();
    await call(a, "POST", `/communities/${c.slug}/join`, {});
    await call(m, "POST", `/communities/${c.slug}/join`, {});
    const list = await res(await call(owner, "GET", `/communities/${c.slug}/members`));
    const refOf = (w: string) => {
      const row = list.members.find((x: Json) => x.card.wallet === w);
      return row.ref as string;
    };
    expect(
      (
        await call(owner, "POST", `/communities/${c.slug}/roles`, {
          wallet: refOf(a.wallet),
          role: "admin",
        })
      ).status,
    ).toBe(200);
    // A plain member can't change roles.
    expect(
      (
        await call(m, "POST", `/communities/${c.slug}/roles`, {
          wallet: refOf(a.wallet),
          role: "member",
        })
      ).status,
    ).toBeGreaterThanOrEqual(400);
    // An admin can make a mod but can't touch the owner.
    expect(
      (
        await call(a, "POST", `/communities/${c.slug}/roles`, {
          wallet: refOf(m.wallet),
          role: "mod",
        })
      ).status,
    ).toBe(200);
    const ownerRef = refOf(owner.wallet);
    const demote = await call(a, "POST", `/communities/${c.slug}/roles`, {
      wallet: ownerRef,
      role: "member",
    });
    expect(demote.status).toBeGreaterThanOrEqual(400);

    // Transfer: offered, nothing changes until the other side accepts.
    expect(
      (await call(owner, "POST", `/communities/${c.slug}/transfer`, { wallet: refOf(a.wallet) }))
        .status,
    ).toBe(200);
    let row = await env.DB.prepare("SELECT owner FROM communities WHERE id = ?1")
      .bind(c.id)
      .first<Json>();
    expect(row.owner).toBe(owner.wallet);
    expect(
      (await call(m, "POST", `/communities/${c.slug}/transfer/accept`)).status,
    ).toBeGreaterThanOrEqual(400);
    expect((await call(a, "POST", `/communities/${c.slug}/transfer/accept`)).status).toBe(200);
    row = await env.DB.prepare("SELECT owner FROM communities WHERE id = ?1")
      .bind(c.id)
      .first<Json>();
    expect(row.owner).toBe(a.wallet);
    const after = (await res(await call(owner, "GET", `/communities/${c.slug}`))).community;
    expect(after.me.role).toBe("admin");
  });

  it("non-team members get 403 on settings", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const p = await signIn();
    await call(p, "POST", `/communities/${c.slug}/join`, {});
    expect(
      (await call(p, "PATCH", `/communities/${c.slug}`, { description: "mine now" })).status,
    ).toBe(403);
    expect(
      (await call(owner, "PATCH", `/communities/${c.slug}`, { description: "ok" })).status,
    ).toBe(200);
  });
});

describe("events and announcements", () => {
  it("RSVP counts stay exact and the reminder fires once", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const p = await signIn();
    await call(p, "POST", `/communities/${c.slug}/join`, {});
    const startsAt = nowSecs() + 600;
    const made = await call(owner, "POST", `/communities/${c.slug}/events`, {
      kind: "special_prediction",
      title: "SOL call night",
      startsAt,
      endsAt: startsAt + 3600,
    });
    expect(made.status).toBe(201);
    const ev = (await res(made)).event;
    const path = `/communities/${c.slug}/events/${ev.id}/rsvp`;
    await call(p, "PUT", path);
    await call(p, "PUT", path);
    expect(
      (
        await env.DB.prepare("SELECT rsvp_count FROM community_events WHERE id = ?1")
          .bind(ev.id)
          .first<Json>()
      ).rsvp_count,
    ).toBe(1);
    const outsider = await signIn();
    expect((await call(outsider, "PUT", path)).status).toBe(404);

    const t = nowSecs();
    expect(await runEventReminders(env, t)).toBe(1);
    expect(await runEventReminders(env, t + 60)).toBe(0);
    await call(p, "DELETE", path);
    expect(
      (
        await env.DB.prepare("SELECT rsvp_count FROM community_events WHERE id = ?1")
          .bind(ev.id)
          .first<Json>()
      ).rsvp_count,
    ).toBe(0);
  });

  it("refuses an event that ends before it starts, and a tournament before Wave 4", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const s = nowSecs() + 3600;
    expect(
      (
        await call(owner, "POST", `/communities/${c.slug}/events`, {
          kind: "competition",
          title: "Backwards",
          startsAt: s,
          endsAt: s - 10,
        })
      ).status,
    ).toBe(400);
    const t = await call(owner, "POST", `/communities/${c.slug}/events`, {
      kind: "tournament",
      title: "Big one",
      startsAt: s,
      endsAt: s + 3600,
    });
    expect(t.status).toBeGreaterThanOrEqual(400);
  });

  it("announcements are team-only and fan out once to opted-in members", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const p = await signIn();
    const quiet = await signIn();
    await call(p, "POST", `/communities/${c.slug}/join`, {});
    await call(quiet, "POST", `/communities/${c.slug}/join`, {});
    await call(quiet, "PATCH", `/communities/${c.slug}/me`, { notifyPref: "none" });
    expect(
      (await call(p, "POST", `/communities/${c.slug}/announcements`, { text: "hi" })).status,
    ).toBe(403);
    const ok = await call(owner, "POST", `/communities/${c.slug}/announcements`, {
      text: "Vault night is on",
    });
    expect(ok.status).toBe(201);
    const t = nowSecs();
    await runAnnouncementFanout(env, t);
    await runAnnouncementFanout(env, t + 60);
    const rows = await env.DB.prepare(
      "SELECT wallet FROM notifications WHERE kind = 'community_announcement' AND wallet IN (?1, ?2)",
    )
      .bind(p.wallet, quiet.wallet)
      .all<{ wallet: string }>();
    expect(rows.results.map((r) => r.wallet)).toEqual([p.wallet]);
    const list = await res(await call(p, "GET", `/communities/${c.slug}/announcements`));
    expect(list.announcements[0].text).toBe("Vault night is on");
  });
});

describe("discovery", () => {
  it("never lists private or archived communities, and recommended skips joined ones", async () => {
    const owner = await creator();
    const open = await makeCommunity(owner, { tags: ["sol"] });
    await env.DB.prepare("UPDATE communities SET member_count = 400 WHERE id = ?1")
      .bind(open.id)
      .run();
    const priv = await makeCommunity(await creator(), { visibility: "private", tags: ["sol"] });
    const goneOwner = await creator();
    const gone = await makeCommunity(goneOwner, { tags: ["sol"] });
    expect((await call(goneOwner, "POST", `/communities/${gone.slug}/archive`)).status).toBe(200);
    const viewer = await signIn();
    const ids = async (mode: string, who: User | null = viewer) =>
      (
        (await res(await call(who, "GET", `/discover/communities?mode=${mode}`)))
          .communities as Json[]
      ).map((x) => x.id);
    for (const mode of ["popular", "trending"]) {
      const got = await ids(mode, null);
      expect(got, mode).toContain(open.id);
      expect(got, mode).not.toContain(priv.id);
      expect(got, mode).not.toContain(gone.id);
    }
    await call(viewer, "POST", `/communities/sol/join`, { rulesVersion: 1 });
    expect(await ids("recommended")).not.toContain("sol");
    const search = await res(
      await call(null, "GET", `/discover/communities?mode=search&q=${open.slug}`),
    );
    expect(search.communities.map((x: Json) => x.id)).toEqual([open.id]);
    expect((await call(null, "GET", "/discover/communities?mode=recommended")).status).toBe(401);
    expect((await call(null, "GET", "/discover/communities?mode=search&q=a")).status).toBe(400);
  });
});

describe("stats and the leaderboard feeder", () => {
  it("running the rollup twice leaves the same rows", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const p = await signIn();
    await call(p, "POST", `/communities/${c.slug}/join`, {});
    const t = nowSecs();
    const snap = async () =>
      (
        await env.DB.prepare(
          `SELECT community_id, members, joined_7d, posts_7d, events_upcoming, trending_score
           FROM community_stats ORDER BY community_id`,
        ).all()
      ).results;
    await runStatsRollup(env, t, true);
    const one = await snap();
    await runStatsRollup(env, t, true);
    expect(await snap()).toEqual(one);
    const mine = one.find((r) => (r as Json).community_id === c.id) as Json;
    expect(mine.joined_7d).toBe(2);
  });

  it("rebuilds at most 50 boards a day and skips communities with no new settled ticket", async () => {
    const calls: string[] = [];
    const original = boardEngine.rebuild;
    const ready = boardEngine.ready;
    boardEngine.ready = () => true;
    boardEngine.rebuild = async (_e, id) => {
      calls.push(id);
      return true;
    };
    try {
      await env.DB.exec("DELETE FROM community_job_state WHERE name LIKE 'board:%'");
      const owner = await creator();
      const c = await makeCommunity(owner);
      await env.DB.prepare("UPDATE communities SET member_count = 9 WHERE id = ?1")
        .bind(c.id)
        .run();
      const t = nowSecs();
      // No settled ticket for any member: nothing to rebuild, no budget spent.
      expect(await runBoardFeeder(env, t)).toEqual([]);
      expect(calls).toEqual([]);

      // A member's ticket settles: the board is rebuilt, then left alone until something changes.
      await env.DB.prepare(
        `INSERT INTO rounds (address, pool, state, lock_ts, closed_at) VALUES ('rb1', 'p', 1, ?1, ?1)`,
      )
        .bind(t)
        .run();
      await env.DB.prepare(
        "INSERT INTO tickets (address, round, pool, owner) VALUES (?1, 'rb1', 'p', ?2)",
      )
        .bind(randomAddress(), owner.wallet)
        .run();
      await env.DB.prepare(
        "UPDATE community_stats SET board_rebuilt_at = ?2 WHERE community_id = ?1",
      )
        .bind(c.id, t - 4000)
        .run();
      const first = await runBoardFeeder(env, t);
      expect(first).toContain(c.id);
      expect(await runBoardFeeder(env, t + 300)).not.toContain(c.id);

      // The daily cap stops everything.
      const day = new Date(t * 1000).toISOString().slice(0, 10);
      await env.DB.batch([
        env.DB.prepare(
          "INSERT OR REPLACE INTO community_job_state (name, value, updated_at) VALUES ('board:day', ?1, 1)",
        ).bind(day),
        env.DB.prepare(
          "INSERT OR REPLACE INTO community_job_state (name, value, updated_at) VALUES ('board:used', ?1, 1)",
        ).bind(String(BOARD_DAILY_CAP)),
      ]);
      calls.length = 0;
      expect(await runBoardFeeder(env, t + 4000)).toEqual([]);
      expect(calls).toEqual([]);
    } finally {
      boardEngine.rebuild = original;
      boardEngine.ready = ready;
    }
  });
});

describe("feature flag", () => {
  it("FEATURE_COMMUNITIES=off answers 404 for every route", async () => {
    const { default: worker } = await import("../src/index");
    const { createExecutionContext, waitOnExecutionContext } = await import("cloudflare:test");
    for (const path of [
      "/api/v1/communities/sol",
      "/api/v1/discover/communities",
      "/api/v1/communities/mine",
    ]) {
      const ctx = createExecutionContext();
      const r = await worker.fetch(
        new Request(`https://safecrack.test${path}`) as Parameters<typeof worker.fetch>[0],
        { ...env, FEATURE_COMMUNITIES: "off" },
        ctx,
      );
      await waitOnExecutionContext(ctx);
      expect(r.status, path).toBe(404);
    }
  });
});

describe("review fixes", () => {
  const addMember = (communityId: string, wallet: string, status = "active") =>
    env.DB.prepare(
      `INSERT INTO community_members (community_id, wallet, role, status, joined_at, updated_at)
       VALUES (?1, ?2, 'member', ?3, 1, 1)`,
    ).bind(communityId, wallet, status);

  it("roles: every refusal is the same 403, so nobody can probe membership", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const member = await signIn();
    const outsider = await signIn();
    await call(member, "POST", `/communities/${c.slug}/join`, {});
    const ask = async (who: User, wallet: string) => {
      const r = await call(who, "POST", `/communities/${c.slug}/roles`, { wallet, role: "mod" });
      return { status: r.status, message: (await errorOf(r)).message };
    };
    const stranger = randomAddress();
    const a = await ask(outsider, member.wallet);
    const b = await ask(outsider, stranger);
    const d = await ask(member, member.wallet);
    expect(a.status).toBe(403);
    expect(a).toEqual(b);
    expect(a).toEqual(d);
    // The team gets the same answer for someone who isn't a member as for a rank they can't touch.
    const e = await ask(owner, stranger);
    const f = await ask(owner, owner.wallet);
    expect(e.status).toBe(403);
    expect(e).toEqual(f);
  });

  it("deciding requests answers with a count, never wallets", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner, { joinMode: "request" });
    const p = await signIn({ ticket: true });
    expect((await call(p, "POST", `/communities/${c.slug}/join`, {})).status).toBe(200);
    const list = await res(await call(owner, "GET", `/communities/${c.slug}/requests`));
    const ref = list.requests[0].ref as string;
    const done = await res(
      await call(owner, "POST", `/communities/${c.slug}/requests`, {
        wallets: [ref],
        action: "accept",
      }),
    );
    expect(done).toEqual({ changed: 1 });
    expect(JSON.stringify(done)).not.toContain(p.wallet);
  });

  it("someone who was turned down can ask only a few times a day", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner, { joinMode: "request" });
    const p = await signIn({ ticket: true });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      statuses.push((await call(p, "POST", `/communities/${c.slug}/join`, {})).status);
      const list = await res(await call(owner, "GET", `/communities/${c.slug}/requests`));
      if (list.requests[0]) {
        await call(owner, "POST", `/communities/${c.slug}/requests`, {
          wallets: [list.requests[0].ref],
          action: "reject",
        });
      }
    }
    expect(statuses.slice(0, 3)).toEqual([200, 200, 200]);
    expect(statuses).toContain(429);
  });

  it("reminders: at most NOTIFY_PER_TICK a tick, cursor moves, left members are skipped", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const startsAt = nowSecs() + 600;
    const made = await call(owner, "POST", `/communities/${c.slug}/events`, {
      kind: "special_prediction",
      title: "Cap night",
      startsAt,
      endsAt: startsAt + 3600,
    });
    const ev = (await res(made)).event;
    const wallets = Array.from({ length: 12 }, () => randomAddress());
    const gone = randomAddress();
    await env.DB.batch([
      ...wallets.map((w) => addMember(c.id, w)),
      addMember(c.id, gone, "left"),
      ...[...wallets, gone].map((w) =>
        env.DB.prepare(
          "INSERT INTO event_rsvps (event_id, wallet, created_at) VALUES (?1, ?2, 1)",
        ).bind(ev.id, w),
      ),
    ]);
    const t = nowSecs();
    // Only this event is due, so the count is exactly the per-tick cap each time.
    await env.DB.prepare("UPDATE community_events SET reminded_at = 1 WHERE id != ?1")
      .bind(ev.id)
      .run();
    let total = 0;
    for (let i = 0; i < 12 / NOTIFY_PER_TICK; i++) {
      const n = await runEventReminders(env, t + 60 * i);
      expect(n).toBe(NOTIFY_PER_TICK);
      total += n;
    }
    expect(total).toBe(12);
    expect(await runEventReminders(env, t + 600)).toBe(0);
    const got = await env.DB.prepare(
      "SELECT wallet FROM notifications WHERE kind = 'system' AND ref_type = 'community_event' AND ref_id = ?1",
    )
      .bind(String(ev.id))
      .all<{ wallet: string }>();
    expect(new Set(got.results.map((r) => r.wallet))).toEqual(new Set(wallets));
  });

  it("leaving or being banned drops RSVPs and their count", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const p = await signIn();
    await call(p, "POST", `/communities/${c.slug}/join`, {});
    const startsAt = nowSecs() + 3600;
    const ev = (
      await res(
        await call(owner, "POST", `/communities/${c.slug}/events`, {
          kind: "competition",
          title: "Drop night",
          startsAt,
          endsAt: startsAt + 600,
        }),
      )
    ).event;
    await call(p, "PUT", `/communities/${c.slug}/events/${ev.id}/rsvp`);
    await call(p, "POST", `/communities/${c.slug}/leave`);
    const row = await env.DB.prepare(
      "SELECT rsvp_count, (SELECT COUNT(*) FROM event_rsvps WHERE event_id = ?1) AS n FROM community_events WHERE id = ?1",
    )
      .bind(ev.id)
      .first<Json>();
    expect(row).toEqual({ rsvp_count: 0, n: 0 });
  });

  it("the cron job does nothing unless FEATURE_COMMUNITIES is on", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const startsAt = nowSecs() + 600;
    const ev = (
      await res(
        await call(owner, "POST", `/communities/${c.slug}/events`, {
          kind: "special_prediction",
          title: "Flag night",
          startsAt,
          endsAt: startsAt + 600,
        }),
      )
    ).event;
    await call(owner, "PUT", `/communities/${c.slug}/events/${ev.id}/rsvp`);
    await env.DB.prepare("UPDATE community_events SET reminded_at = 1 WHERE id != ?1")
      .bind(ev.id)
      .run();
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    await communitiesJob.run({ ...env, FEATURE_COMMUNITIES: undefined }, ctx, Date.now());
    await communitiesJob.run({ ...env, FEATURE_COMMUNITIES: "off" }, ctx, Date.now());
    const due = () =>
      env.DB.prepare("SELECT reminded_at, reminder_cursor FROM community_events WHERE id = ?1")
        .bind(ev.id)
        .first<Json>();
    expect(await due()).toEqual({ reminded_at: null, reminder_cursor: null });
    await communitiesJob.run(env, ctx, Date.now());
    expect((await due()).reminded_at).not.toBeNull();
  });

  it("routes are closed when the flag is unset, not only when it is off", async () => {
    const { default: worker } = await import("../src/index");
    const { createExecutionContext, waitOnExecutionContext } = await import("cloudflare:test");
    const ctx = createExecutionContext();
    const r = await worker.fetch(
      new Request("https://safecrack.test/api/v1/communities/sol") as Parameters<
        typeof worker.fetch
      >[0],
      { ...env, FEATURE_COMMUNITIES: undefined },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(r.status).toBe(404);
  });

  it("an owner can't undo a moderation takedown, and restore respects the 3-owned limit", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    await contentAdapter("community")?.remove(env, c.id, "test");
    const stuck = await call(owner, "DELETE", `/communities/${c.slug}/archive`);
    expect(stuck.status).toBe(403);
    expect(
      (
        await env.DB.prepare("SELECT removed_by FROM communities WHERE id = ?1")
          .bind(c.id)
          .first<Json>()
      ).removed_by,
    ).toBe("moderation");
    await contentAdapter("community")?.restore(env, c.id);
    expect((await call(owner, "GET", `/communities/${c.slug}`)).status).toBe(200);

    // Archive one, fill the other two slots plus a fresh one, then restore: no room.
    await call(owner, "POST", `/communities/${c.slug}/archive`);
    for (let i = 0; i < 3; i++) {
      await env.DB.prepare(
        `INSERT INTO communities (id, slug, slug_key, name, owner, created_at, updated_at, last_active_at)
         VALUES (?1, ?1, ?1, 'x', ?2, 1, 1, 1)`,
      )
        .bind(uniq("fill"), owner.wallet)
        .run();
    }
    const back = await call(owner, "DELETE", `/communities/${c.slug}/archive`);
    expect(back.status).toBe(409);
  });

  it("two creates at once can't slip under the limits", async () => {
    const owner = await creator();
    const out = await Promise.all(
      [0, 1].map(() =>
        call(owner, "POST", "/communities", { slug: uniq("at"), name: `Atomic crew ${uniq("n")}` }),
      ),
    );
    expect(out.map((r) => r.status).sort()).toEqual([201, 403]);
  });

  it("the last use of an invite goes to one of two joins at once", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner, { joinMode: "invite" });
    const inv = (
      await res(
        await call(owner, "POST", `/communities/${c.slug}/invites`, {
          maxUses: 1,
          expiresHours: 24,
        }),
      )
    ).invite;
    const [x, y] = await Promise.all([signIn(), signIn()]);
    const out = await Promise.all(
      [x, y].map((u) => call(u, "POST", `/communities/${c.slug}/join`, { invite: inv.code })),
    );
    expect(out.map((r) => r.status).sort()).toEqual([200, 400]);
  });

  it("search matches the start of the address only", async () => {
    const hit = await res(await call(null, "GET", "/discover/communities?mode=search&q=sol"));
    expect(hit.communities.map((x: Json) => x.slug)).toContain("sol");
    const infix = await res(await call(null, "GET", "/discover/communities?mode=search&q=ommun"));
    expect(infix.communities).toEqual([]);
  });

  it("a private community gives outsiders no rules, member count or chat room", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner, { visibility: "private", rules: ["Be kind."] });
    const outsider = await signIn();
    const page = (await res(await call(outsider, "GET", `/communities/${c.slug}`))).community;
    expect(page.rules).toEqual([]);
    expect(page.memberCount).toBe(0);
    expect(page.chatRoomId).toBe("");
    expect(page.restricted).toBe(true);
    // Joining with a code still hands the rules back in the 409.
    const inv = (
      await res(
        await call(owner, "POST", `/communities/${c.slug}/invites`, {
          maxUses: 2,
          expiresHours: 24,
        }),
      )
    ).invite;
    const join = await call(outsider, "POST", `/communities/${c.slug}/join`, { invite: inv.code });
    expect(join.status).toBe(409);
    expect(((await join.json()) as Json).error.details.rules).toEqual(["Be kind."]);
  });

  it("an event host has to be an active member", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const startsAt = nowSecs() + 3600;
    const r = await call(owner, "POST", `/communities/${c.slug}/events`, {
      kind: "competition",
      title: "Host check",
      startsAt,
      endsAt: startsAt + 600,
      host: randomAddress(),
    });
    expect(r.status).toBe(400);
  });

  it("the feeder reads nothing with leaderboards off, and writes a real community board with it on", async () => {
    await env.DB.exec("DELETE FROM community_job_state WHERE name LIKE 'board:%'");
    const owner = await creator();
    const c = await makeCommunity(owner);
    await env.DB.prepare("UPDATE communities SET member_count = 9 WHERE id = ?1").bind(c.id).run();
    const t = nowSecs();
    const meta = () =>
      env.DB.prepare("SELECT COUNT(*) AS n FROM board_meta WHERE scope = ?1")
        .bind(`community:${c.id}`)
        .first<{ n: number }>();
    expect(await runBoardFeeder({ ...env, FEATURE_LEADERBOARDS: "off" }, t)).toEqual([]);
    await env.DB.prepare(
      `INSERT INTO rounds (address, pool, state, lock_ts, closed_at) VALUES ('rbx', 'p', 1, ?1, ?1)`,
    )
      .bind(t)
      .run();
    await env.DB.prepare(
      "INSERT INTO tickets (address, round, pool, owner) VALUES (?1, 'rbx', 'p', ?2)",
    )
      .bind(randomAddress(), owner.wallet)
      .run();
    await env.DB.prepare(
      "INSERT OR REPLACE INTO community_stats (community_id, board_rebuilt_at, computed_at) VALUES (?1, ?2, 0)",
    )
      .bind(c.id, t - 4000)
      .run();
    expect((await meta())?.n).toBe(0);
    expect(await runBoardFeeder({ ...env, FEATURE_LEADERBOARDS: "on" }, t)).toContain(c.id);
    expect((await meta())?.n).toBe(1);
  });

  it("look-alike letters from other alphabets fold to the same skeleton", () => {
    expect(skeleton("sоl")).toBe(skeleton("sol")); // Cyrillic о
    expect(skeleton("аdmin")).toBe(skeleton("admin")); // Cyrillic а
  });

  it("member refs fail closed without NONCE_SECRET", async () => {
    await expect(memberRef({ NONCE_SECRET: undefined }, "c1", randomAddress())).rejects.toThrow();
  });
});

describe("review fixes, round 2", () => {
  const addMember = (communityId: string, wallet: string, status = "active") =>
    env.DB.prepare(
      `INSERT INTO community_members (community_id, wallet, role, status, joined_at, updated_at)
       VALUES (?1, ?2, 'member', ?3, 1, 1)`,
    ).bind(communityId, wallet, status);
  const today = () => new Date().toISOString().slice(0, 10);
  const setBudget = (used: number) =>
    env.DB.batch([
      env.DB.prepare(
        "INSERT OR REPLACE INTO community_job_state (name, value, updated_at) VALUES ('notify:day', ?1, 1)",
      ).bind(today()),
      env.DB.prepare(
        "INSERT OR REPLACE INTO community_job_state (name, value, updated_at) VALUES ('notify:used', ?1, 1)",
      ).bind(String(used)),
    ]);
  const hide = (wallet: string) =>
    env.DB.prepare(
      `INSERT OR REPLACE INTO profiles (wallet, wallet_visibility, profile_visibility, created_at, updated_at)
       VALUES (?1, 'hidden', 'public', 1, 1)`,
    )
      .bind(wallet)
      .run();
  const newEvent = async (owner: User, slug: string, title: string, inSecs = 600) => {
    const startsAt = nowSecs() + inSecs;
    return (
      await res(
        await call(owner, "POST", `/communities/${slug}/events`, {
          kind: "special_prediction",
          title,
          startsAt,
          endsAt: startsAt + 3600,
        }),
      )
    ).event;
  };
  const rsvps = (id: number) =>
    env.DB.prepare("SELECT rsvp_count FROM community_events WHERE id = ?1")
      .bind(id)
      .first<{ rsvp_count: number }>();

  it("RSVP DELETE (and PUT) answer the same 404 for non-members, banned, private outsiders and removed communities", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const member = await signIn();
    await call(member, "POST", `/communities/${c.slug}/join`, {});
    const ev = await newEvent(owner, c.slug, "RSVP night");
    const path = `/communities/${c.slug}/events/${ev.id}/rsvp`;
    expect((await call(member, "PUT", path)).status).toBe(200);

    const outsider = await signIn();
    const gone = await call(outsider, "DELETE", path);
    expect(gone.status).toBe(404);
    const body = await gone.text();
    expect((await call(outsider, "PUT", path)).status).toBe(404);
    // The same body as for a community that doesn't exist.
    const none = await call(outsider, "DELETE", `/communities/nope-${uniq("x")}/events/1/rsvp`);
    expect(none.status).toBe(404);
    expect(JSON.parse(body).error.message).toBe((await errorOf(none)).message);
    expect((await rsvps(ev.id))?.rsvp_count).toBe(1);

    // Banned: the row they left behind is dropped, and they can't touch the count again.
    const list = await res(await call(owner, "GET", `/communities/${c.slug}/members`));
    const ref = list.members.find((m: Json) => m.card.wallet === member.wallet).ref;
    await call(owner, "POST", `/communities/${c.slug}/bans`, { wallet: ref });
    expect((await call(member, "DELETE", path)).status).toBe(404);
    expect((await call(member, "PUT", path)).status).toBe(404);
    expect((await rsvps(ev.id))?.rsvp_count).toBe(0);

    // A private community's outsider, and a taken-down community's old member.
    const powner = await creator();
    const priv = await makeCommunity(powner, { visibility: "private", joinMode: "invite" });
    const pev = await newEvent(powner, priv.slug, "Secret night");
    expect(
      (await call(outsider, "DELETE", `/communities/${priv.slug}/events/${pev.id}/rsvp`)).status,
    ).toBe(404);
    const stay = await signIn();
    await env.DB.batch([addMember(c.id, stay.wallet)]);
    resetAccessCache();
    expect((await call(stay, "PUT", path)).status).toBe(200);
    await contentAdapter("community")?.remove(env, c.id, "test");
    resetAccessCache();
    expect((await call(stay, "DELETE", path)).status).toBe(404);
    expect((await rsvps(ev.id))?.rsvp_count).toBe(1);
  });

  it("hidden wallets stay out of the members, requests and mod log responses", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner, { joinMode: "request" });
    const member = await signIn();
    const asker = await signIn({ ticket: true });
    await env.DB.batch([addMember(c.id, member.wallet)]);
    await hide(member.wallet);
    await hide(asker.wallet);
    expect((await call(asker, "POST", `/communities/${c.slug}/join`, {})).status).toBe(200);
    await env.DB.prepare(
      `INSERT INTO mod_log (actor, action, target_kind, target_id, target_wallet, scope, reason, created_at)
       VALUES (?1, 'ban', 'member', ?2, ?2, ?3, 'spam', 1)`,
    )
      .bind(owner.wallet, member.wallet, `community:${c.id}`)
      .run();
    for (const path of ["members", "requests", "modlog"]) {
      const r = await call(owner, "GET", `/communities/${c.slug}/${path}`);
      expect(r.status).toBe(200);
      const text = await r.text();
      expect(text).not.toContain(member.wallet);
      expect(text).not.toContain(asker.wallet);
    }
    // A hidden member still has a usable ref for the team.
    const members = await res(await call(owner, "GET", `/communities/${c.slug}/members`));
    expect(members.members.some((m: Json) => typeof m.ref === "string")).toBe(true);
  });

  it("rejects an RSVP write even if the caller was authorized before membership changed", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const member = await signIn();
    await env.DB.batch([addMember(c.id, member.wallet)]);
    const ev = await newEvent(owner, c.slug, "Concurrent departure");
    // Mimic a departure on another isolate, after the request's earlier membership check.
    await env.DB.prepare("DELETE FROM community_members WHERE community_id = ? AND wallet = ?")
      .bind(c.id, member.wallet)
      .run();
    await expect(setRsvp(env, c.id, ev.id, member.wallet, true, nowSecs())).rejects.toMatchObject({
      code: "not_found",
    });
    const recorded = await env.DB.prepare(
      "SELECT 1 FROM event_rsvps WHERE event_id = ? AND wallet = ?",
    )
      .bind(ev.id, member.wallet)
      .first();
    expect(recorded).toBeNull();
  });

  it("requires a scoped ref to select an event host or transfer recipient who hides their wallet", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const target = await signIn();
    await env.DB.batch([addMember(c.id, target.wallet)]);
    await hide(target.wallet);
    const listing = await res(await call(owner, "GET", `/communities/${c.slug}/members`));
    const ref = listing.members.find((m: Json) => m.card.wallet === null)?.ref;
    expect(typeof ref).toBe("string");
    const foreign = await memberRef(env, `other-${c.id}`, target.wallet);
    const startsAt = nowSecs() + 600;
    const hostEvent = (host: string) =>
      call(owner, "POST", `/communities/${c.slug}/events`, {
        kind: "special_prediction",
        title: "SOL call night",
        startsAt,
        endsAt: startsAt + 3600,
        host,
      });
    const transfer = (wallet: string) =>
      call(owner, "POST", `/communities/${c.slug}/transfer`, { wallet });
    for (const invalid of [target.wallet, foreign]) {
      const rejected = await hostEvent(invalid);
      expect(rejected.status).toBe(400);
      expect((await errorOf(rejected)).message).toBe(
        "The host has to be a member of this community.",
      );
    }
    const event = await hostEvent(ref);
    expect(event.status, await event.clone().text()).toBe(201);
    expect(await event.text()).not.toContain(target.wallet);

    expect((await transfer(target.wallet)).status).toBe(404);
    expect((await transfer(foreign)).status).toBe(404);
    expect((await transfer(ref)).status).toBe(200);
    const shown = await call(owner, "GET", `/communities/${c.slug}`);
    expect(shown.status).toBe(200);
    expect(await shown.text()).not.toContain(target.wallet);
  });

  it("the daily notify budget stops sends at 2,000 and counts what was spent", async () => {
    await setBudget(2_000);
    const owner = await creator();
    const c = await makeCommunity(owner);
    const ev = await newEvent(owner, c.slug, "Budget night");
    await call(owner, "PUT", `/communities/${c.slug}/events/${ev.id}/rsvp`);
    await env.DB.prepare("UPDATE community_events SET reminded_at = 1 WHERE id != ?1")
      .bind(ev.id)
      .run();
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    await communitiesJob.run(env, ctx, Date.now());
    const due = () =>
      env.DB.prepare("SELECT reminded_at FROM community_events WHERE id = ?1")
        .bind(ev.id)
        .first<Json>();
    expect((await due()).reminded_at).toBeNull();
    expect(await runEventReminders(env, nowSecs())).toBe(0);
    // One left in the budget: exactly one goes out, then the counter is full.
    await setBudget(1_999);
    expect(await runEventReminders(env, nowSecs())).toBe(1);
    const used = await env.DB.prepare(
      "SELECT value FROM community_job_state WHERE name = 'notify:used'",
    ).first<{ value: string }>();
    expect(Number(used?.value)).toBe(2_000);
    await env.DB.exec("DELETE FROM community_job_state WHERE name LIKE 'notify:%'");
  });

  it("reminders and announcements share one per-tick cap", async () => {
    await env.DB.exec("DELETE FROM community_job_state WHERE name LIKE 'notify:%'");
    const owner = await creator();
    const c = await makeCommunity(owner);
    const ev = await newEvent(owner, c.slug, "Shared night");
    const wallets = Array.from({ length: 5 }, () => randomAddress());
    await env.DB.batch(wallets.map((w) => addMember(c.id, w)));
    await env.DB.prepare(
      "INSERT INTO event_rsvps (event_id, wallet, created_at) VALUES (?1, ?2, 1)",
    )
      .bind(ev.id, wallets[0])
      .run();
    // The author is skipped as "self"; keep them out of the way so the order of wallets can't matter.
    await call(owner, "PATCH", `/communities/${c.slug}/me`, { notifyPref: "none" });
    await call(owner, "POST", `/communities/${c.slug}/announcements`, { text: "Shared cap" });
    await env.DB.batch([
      env.DB.prepare("UPDATE community_events SET reminded_at = 1 WHERE id != ?1").bind(ev.id),
      env.DB.prepare(
        "UPDATE community_announcements SET notified_at = 1 WHERE community_id != ?1",
      ).bind(c.id),
    ]);
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    await communitiesJob.run(env, ctx, Date.now());
    const count = async (kind: string) =>
      (
        await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM notifications WHERE kind = ?1 AND (ref_id = ?2 OR ref_id = ?3)",
        )
          .bind(kind, String(ev.id), c.id)
          .first<{ n: number }>()
      )?.n;
    // One reminder (its only RSVP) leaves one slot of the two for the announcement.
    expect(await count("system")).toBe(1);
    expect(await count("community_announcement")).toBe(1);
  });

  it("spends a failed reminder attempt and retries that wallet on the next invocation", async () => {
    await env.DB.exec("DELETE FROM community_job_state WHERE name LIKE 'notify:%'");
    const owner = await creator();
    const c = await makeCommunity(owner);
    const ev = await newEvent(owner, c.slug, "Retry night");
    const wallets = [randomAddress(), randomAddress()].sort();
    await env.DB.batch(wallets.map((wallet) => addMember(c.id, wallet)));
    await env.DB.batch(
      wallets.map((wallet) =>
        env.DB.prepare(
          "INSERT INTO event_rsvps (event_id, wallet, created_at) VALUES (?, ?, 1)",
        ).bind(ev.id, wallet),
      ),
    );
    await call(owner, "PATCH", `/communities/${c.slug}/me`, { notifyPref: "none" });
    await call(owner, "POST", `/communities/${c.slug}/announcements`, {
      text: "Shared attempt budget",
    });
    await env.DB.batch([
      env.DB.prepare("UPDATE community_events SET reminded_at = 1 WHERE id != ?").bind(ev.id),
      env.DB.prepare(
        "UPDATE community_announcements SET notified_at = 1 WHERE community_id != ?",
      ).bind(c.id),
    ]);

    let attempts = 0;
    const failingDb = new Proxy(env.DB, {
      get(db, key) {
        if (key === "prepare")
          return (sql: string) => {
            if (sql.includes("FROM notification_keys") && ++attempts === 2) {
              throw new Error("D1_ERROR: database busy");
            }
            return db.prepare(sql);
          };
        const value = Reflect.get(db, key);
        return typeof value === "function" ? value.bind(db) : value;
      },
    });
    const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    await communitiesJob.run({ ...env, DB: failingDb }, ctx, Date.now());
    expect(attempts).toBe(2);
    const pending = await env.DB.prepare(
      "SELECT reminder_cursor, reminded_at FROM community_events WHERE id = ?",
    )
      .bind(ev.id)
      .first();
    expect(pending).toEqual({ reminder_cursor: wallets[0], reminded_at: null });
    expect(await runEventReminders(env, nowSecs())).toBe(1);
  });

  it("announcements go out a page at a time, once per member, then stop", async () => {
    await env.DB.exec("DELETE FROM community_job_state WHERE name LIKE 'notify:%'");
    const owner = await creator();
    const c = await makeCommunity(owner);
    const wallets = Array.from({ length: 4 }, () => randomAddress());
    await env.DB.batch(wallets.map((w) => addMember(c.id, w)));
    await call(owner, "POST", `/communities/${c.slug}/announcements`, { text: "Paging" });
    await env.DB.prepare(
      "UPDATE community_announcements SET notified_at = 1 WHERE community_id != ?1",
    )
      .bind(c.id)
      .run();
    const t = nowSecs();
    const sent: number[] = [];
    for (let i = 0; i < 5; i++) sent.push(await runAnnouncementFanout(env, t + i, 2));
    // The owner plus four members get it: 2, 2, 1, then nothing.
    expect(sent).toEqual([2, 2, 1, 0, 0]);
    const rows = await env.DB.prepare(
      "SELECT wallet FROM notifications WHERE kind = 'community_announcement' AND ref_id = ?1",
    )
      .bind(c.id)
      .all<{ wallet: string }>();
    // The author (the owner) isn't told about their own announcement.
    expect(rows.results).toHaveLength(4);
    expect(new Set(rows.results.map((r) => r.wallet)).size).toBe(4);
    await env.DB.exec("DELETE FROM community_job_state WHERE name LIKE 'notify:%'");
  });

  it("fan-out and reminders skip archived and removed communities", async () => {
    await env.DB.exec("DELETE FROM community_job_state WHERE name LIKE 'notify:%'");
    const owner = await creator();
    const c = await makeCommunity(owner);
    const ev = await newEvent(owner, c.slug, "Archived night");
    await call(owner, "PUT", `/communities/${c.slug}/events/${ev.id}/rsvp`);
    await call(owner, "POST", `/communities/${c.slug}/announcements`, { text: "Before archive" });
    await env.DB.batch([
      env.DB.prepare("UPDATE community_events SET reminded_at = 1 WHERE id != ?1").bind(ev.id),
      env.DB.prepare(
        "UPDATE community_announcements SET notified_at = 1 WHERE community_id != ?1",
      ).bind(c.id),
    ]);
    expect((await call(owner, "POST", `/communities/${c.slug}/archive`)).status).toBe(200);
    expect(await runEventReminders(env, nowSecs())).toBe(0);
    expect(await runAnnouncementFanout(env, nowSecs())).toBe(0);
    await contentAdapter("community")?.remove(env, c.id, "test");
    expect(await runEventReminders(env, nowSecs())).toBe(0);
    expect(await runAnnouncementFanout(env, nowSecs())).toBe(0);
  });

  it("a community board follows the community's own read rule, and goes when it stops being public", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const outsider = await signIn();
    const scope = `community:${c.id}`;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO board_meta (scope, period_key, computed_at, row_count) VALUES (?1, 'all', 1, 1)",
      ).bind(scope),
      env.DB.prepare(
        `INSERT INTO board_entries (scope, period_key, metric, wallet, score, calls, correct, tickets, perfect, streak, updated_at)
         VALUES (?1, 'all', 'accuracy', ?2, 1, 5, 5, 1, 1, 1, 1)`,
      ).bind(scope, owner.wallet),
    ]);
    const board = (u: User | null, sc = scope) =>
      lb(`/api/v1/leaderboards/${sc}/all`, { cookie: u?.cookie });
    const publicBoard = await board(null);
    expect(publicBoard.status).toBe(200);
    expect(publicBoard.headers.get("cache-control")).toBe("private, no-store");
    // A community nobody knows answers the same 404 as one that is hidden.
    expect((await board(null, "community:nope")).status).toBe(404);

    expect(
      (await call(owner, "PATCH", `/communities/${c.slug}`, { visibility: "private" })).status,
    ).toBe(200);
    resetAccessCache();
    const rowsLeft = () =>
      env.DB.prepare("SELECT COUNT(*) AS n FROM board_entries WHERE scope = ?1")
        .bind(scope)
        .first<{ n: number }>();
    expect((await rowsLeft())?.n).toBe(0);
    expect((await board(null)).status).toBe(404);
    expect((await board(outsider)).status).toBe(404);
    const mine = await board(owner);
    expect(mine.status).toBe(200);
    expect(mine.headers.get("cache-control")).toContain("no-store");

    // Archive and takedown drop the rows too.
    for (const how of ["archive", "remove"] as const) {
      const dOwner = await creator();
      const d = await makeCommunity(dOwner);
      const sc = `community:${d.id}`;
      await env.DB.prepare(
        "INSERT INTO board_meta (scope, period_key, computed_at, row_count) VALUES (?1, 'all', 1, 0)",
      )
        .bind(sc)
        .run();
      if (how === "archive") await call(dOwner, "POST", `/communities/${d.slug}/archive`);
      else await contentAdapter("community")?.remove(env, d.id, "test");
      resetAccessCache();
      const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM board_meta WHERE scope = ?1")
        .bind(sc)
        .first<{ n: number }>();
      expect(left?.n).toBe(0);
      expect((await board(null, sc)).status).toBe(404);
    }
  });

  it("member handle search: indexed prefix, 20 results at most, a tighter per-wallet limit", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const wallets = Array.from({ length: 25 }, () => randomAddress());
    const stmts = wallets.map((w) => addMember(c.id, w));
    wallets.forEach((w, i) => {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO profiles (wallet, handle, handle_key, avatar, wallet_visibility, profile_visibility, hide_from_boards, created_at, updated_at)
           VALUES (?1, ?2, ?3, 'ring-0', 'public', 'public', 0, 1, 1)`,
        ).bind(w, `zq${i}x`, `zqzz${String(i).padStart(2, "q")}`),
      );
    });
    await env.DB.batch(stmts);
    const found = await res(await call(owner, "GET", `/communities/${c.slug}/members?q=zqzz`));
    expect(found.members).toHaveLength(20);
    expect(found.nextCursor).toBeNull();
    // One letter is too little to search on.
    expect(
      (await res(await call(owner, "GET", `/communities/${c.slug}/members?q=z`))).members,
    ).toEqual([]);
    const limited: number[] = [];
    for (let i = 0; i < 25; i++) {
      limited.push((await call(owner, "GET", `/communities/${c.slug}/members?q=zqzz`)).status);
    }
    expect(limited).toContain(429);
  });

  it("asking to join needs a ticket or a day-old wallet, and at most 5 requests at once", async () => {
    const owner = await creator();
    const young = await signIn();
    const c = await makeCommunity(owner, { joinMode: "request" });
    const refused = await call(young, "POST", `/communities/${c.slug}/join`, {});
    expect(refused.status).toBe(403);
    expect((await refused.json()) as Json).toMatchObject({
      error: { details: { problem: "new_account" } },
    });
    expect((await recount(c.id)).pending_count).toBe(0);
    // A day-old wallet with no ticket is fine too.
    const aged = await signIn({ old: true });
    expect((await call(aged, "POST", `/communities/${c.slug}/join`, {})).status).toBe(200);

    const eager = await signIn({ ticket: true });
    const spare = Array.from({ length: 6 }, () => uniq("pc"));
    for (const id of spare) {
      await env.DB.prepare(
        `INSERT INTO communities (id, slug, slug_key, name, owner, join_mode, created_at, updated_at, last_active_at)
         VALUES (?1, ?1, ?1, 'x', ?2, 'request', 1, 1, 1)`,
      )
        .bind(id, randomAddress())
        .run();
    }
    const statuses: number[] = [];
    for (const id of spare)
      statuses.push((await call(eager, "POST", `/communities/${id}/join`, {})).status);
    expect(statuses.filter((x) => x === 200)).toHaveLength(5);
    expect(statuses.at(-1)).toBe(409);
  });

  it("an invite stops working once the admin who made it is demoted or has left", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner, { joinMode: "invite" });
    const admin = await signIn();
    await call(admin, "POST", `/communities/${c.slug}/join`, {}).catch(() => null);
    await env.DB.batch([addMember(c.id, admin.wallet)]);
    await env.DB.prepare(
      "UPDATE community_members SET role = 'admin' WHERE community_id = ?1 AND wallet = ?2",
    )
      .bind(c.id, admin.wallet)
      .run();
    resetAccessCache();
    const inv = (await res(await call(admin, "POST", `/communities/${c.slug}/invites`, {}))).invite;
    await env.DB.prepare(
      "UPDATE community_members SET role = 'member' WHERE community_id = ?1 AND wallet = ?2",
    )
      .bind(c.id, admin.wallet)
      .run();
    resetAccessCache();
    const p = await signIn();
    const used = await call(p, "POST", `/communities/${c.slug}/join`, { invite: inv.code });
    expect(used.status).toBe(400);
    // The owner's own invites keep working.
    const mine = (await res(await call(owner, "POST", `/communities/${c.slug}/invites`, {})))
      .invite;
    expect(
      (await call(p, "POST", `/communities/${c.slug}/join`, { invite: mine.code })).status,
    ).toBe(200);
  });

  it("a transfer is refused for archived or removed communities and for a full recipient", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const heir = await signIn({ old: true, ticket: true });
    await call(heir, "POST", `/communities/${c.slug}/join`, {});
    const ref = (
      await res(await call(owner, "GET", `/communities/${c.slug}/members`))
    ).members.find((m: Json) => m.card.wallet === heir.wallet).ref;

    // The heir already runs 3 (a taken-down one still counts).
    for (let i = 0; i < 3; i++) {
      await env.DB.prepare(
        `INSERT INTO communities (id, slug, slug_key, name, owner, created_at, updated_at, last_active_at, removed_at, archived_at)
         VALUES (?1, ?1, ?1, 'x', ?2, 1, 1, 1, ?3, ?3)`,
      )
        .bind(uniq("own"), heir.wallet, i === 0 ? 5 : null)
        .run();
    }
    await env.DB.prepare(
      "UPDATE communities SET archived_at = NULL WHERE owner = ?1 AND removed_at IS NULL",
    )
      .bind(heir.wallet)
      .run();
    const full = await call(owner, "POST", `/communities/${c.slug}/transfer`, { wallet: ref });
    expect(full.status).toBe(409);

    await env.DB.prepare("DELETE FROM communities WHERE owner = ?1").bind(heir.wallet).run();
    await call(owner, "POST", `/communities/${c.slug}/archive`);
    const arch = await call(owner, "POST", `/communities/${c.slug}/transfer`, { wallet: ref });
    expect([404, 409]).toContain(arch.status);
    await call(owner, "DELETE", `/communities/${c.slug}/archive`);
    expect(
      (await call(owner, "POST", `/communities/${c.slug}/transfer`, { wallet: ref })).status,
    ).toBe(200);
    // The offer was made while live; it can't be accepted once the community is removed.
    await contentAdapter("community")?.remove(env, c.id, "test");
    resetAccessCache();
    expect((await call(heir, "POST", `/communities/${c.slug}/transfer/accept`)).status).toBe(404);
  });

  it("restoring a takedown keeps an owner's own archive; a removed community can't be edited", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    await call(owner, "POST", `/communities/${c.slug}/archive`);
    await contentAdapter("community")?.remove(env, c.id, "test");
    await contentAdapter("community")?.restore(env, c.id);
    const row = await env.DB.prepare(
      "SELECT archived_at, removed_at FROM communities WHERE id = ?1",
    )
      .bind(c.id)
      .first<Json>();
    expect(row.removed_at).toBeNull();
    expect(row.archived_at).not.toBeNull();

    const dOwner = await creator();
    const d = await makeCommunity(dOwner);
    await contentAdapter("community")?.remove(env, d.id, "test");
    resetAccessCache();
    const edit = await call(dOwner, "PATCH", `/communities/${d.slug}`, {
      description: "new words",
    });
    expect(edit.status).toBe(404);
  });

  it("members list leaves out people the viewer blocked", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const a = await signIn();
    const b = await signIn();
    await call(a, "POST", `/communities/${c.slug}/join`, {});
    await call(b, "POST", `/communities/${c.slug}/join`, {});
    await env.DB.prepare("INSERT INTO blocks (blocker, blocked, created_at) VALUES (?1, ?2, 1)")
      .bind(a.wallet, b.wallet)
      .run();
    const { clearBlockCache } = await import("../src/safety/blocks");
    clearBlockCache();
    const seen = await res(await call(a, "GET", `/communities/${c.slug}/members`));
    const wallets = seen.members.map((m: Json) => m.card.wallet);
    expect(wallets).toContain(owner.wallet);
    expect(wallets).not.toContain(b.wallet);
  });
});

describe("review fixes, round 3", () => {
  const addMember = (communityId: string, wallet: string, status = "active") =>
    env.DB.prepare(
      `INSERT INTO community_members (community_id, wallet, role, status, joined_at, updated_at)
       VALUES (?1, ?2, 'member', ?3, 1, 1)`,
    ).bind(communityId, wallet, status);
  const profile = (wallet: string, walletVis: string, profileVis: string) =>
    env.DB.prepare(
      `INSERT OR REPLACE INTO profiles (wallet, wallet_visibility, profile_visibility, created_at, updated_at)
       VALUES (?1, ?2, ?3, 1, 1)`,
    )
      .bind(wallet, walletVis, profileVis)
      .run();
  /** Every notification insert for this wallet fails, for good. */
  const breakWallet = (wallet: string) =>
    env.DB.exec(
      `CREATE TRIGGER IF NOT EXISTS break_${wallet.slice(0, 8)} BEFORE INSERT ON notifications WHEN NEW.wallet = '${wallet}' BEGIN SELECT RAISE(ABORT, 'broken wallet'); END`,
    );
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const newEvent = async (owner: User, slug: string, title: string, startsAt: number) =>
    (
      await res(
        await call(owner, "POST", `/communities/${slug}/events`, {
          kind: "special_prediction",
          title,
          startsAt,
          endsAt: startsAt + 3600,
        }),
      )
    ).event;
  /** Wallets in the order the fan-out pages them. */
  const sortedWallets = (n: number) => Array.from({ length: n }, () => randomAddress()).sort();
  const notified = async (kind: string, wallets: string[]) =>
    new Set(
      (
        await env.DB.prepare(
          `SELECT wallet FROM notifications WHERE kind = ?1 AND wallet IN (${wallets.map(() => "?").join(",")})`,
        )
          .bind(kind, ...wallets)
          .all<{ wallet: string }>()
      ).results.map((r) => r.wallet),
    );

  it("a reminder skips a wallet that keeps failing, and the rest still get theirs", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const ev = await newEvent(owner, c.slug, "Broken night", nowSecs() + 600);
    const [bad, ...good] = sortedWallets(4) as [string, ...string[]];
    await env.DB.batch([
      ...[bad, ...good].map((w) => addMember(c.id, w)),
      ...[bad, ...good].map((w) =>
        env.DB.prepare(
          "INSERT INTO event_rsvps (event_id, wallet, created_at) VALUES (?1, ?2, 1)",
        ).bind(ev.id, w),
      ),
      env.DB.prepare("UPDATE community_events SET reminded_at = 1 WHERE id != ?1").bind(ev.id),
    ]);
    await breakWallet(bad);
    const t = nowSecs();
    const row = () =>
      env.DB.prepare("SELECT reminder_cursor, reminded_at FROM community_events WHERE id = ?1")
        .bind(ev.id)
        .first<Json>();
    // First failure: nothing moves, so the wallet is tried again.
    expect(await runEventReminders(env, t)).toBe(0);
    expect(await row()).toEqual({ reminder_cursor: null, reminded_at: null });
    // Second failure: skipped, and the page carries on past it.
    expect(await runEventReminders(env, t + 60)).toBe(1);
    for (let i = 2; i < 8 && !(await row()).reminded_at; i++) {
      await runEventReminders(env, t + 60 * i);
    }
    expect((await row()).reminded_at).not.toBeNull();
    expect(await notified("system", [bad, ...good])).toEqual(new Set(good));
    const left = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM community_job_state WHERE name = ?1",
    )
      .bind(`fail:reminder:${ev.id}`)
      .first<{ n: number }>();
    expect(left?.n).toBe(0);
  });

  it("an announcement skips a wallet that keeps failing and ends up done", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const [bad, ...good] = sortedWallets(4) as [string, ...string[]];
    await env.DB.batch([
      ...[bad, ...good].map((w) => addMember(c.id, w)),
      // The owner is a member too and could sort ahead of the broken wallet.
      env.DB.prepare(
        "UPDATE community_members SET notify_pref = 'none' WHERE community_id = ?1 AND wallet = ?2",
      ).bind(c.id, owner.wallet),
    ]);
    await call(owner, "POST", `/communities/${c.slug}/announcements`, { text: "Stuck?" });
    await env.DB.prepare(
      "UPDATE community_announcements SET notified_at = 1 WHERE community_id != ?1",
    )
      .bind(c.id)
      .run();
    await breakWallet(bad);
    const t = nowSecs();
    const row = () =>
      env.DB.prepare("SELECT notified_at FROM community_announcements WHERE community_id = ?1")
        .bind(c.id)
        .first<{ notified_at: number | null }>();
    expect(await runAnnouncementFanout(env, t)).toBe(0);
    expect((await row())?.notified_at).toBeNull();
    for (let i = 1; i < 8 && !(await row())?.notified_at; i++) {
      await runAnnouncementFanout(env, t + 60 * i);
    }
    expect((await row())?.notified_at).not.toBeNull();
    expect(await notified("community_announcement", [bad, ...good])).toEqual(new Set(good));
  });

  it("a failing wallet never starves the stats pass or the leaderboard feeder", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    // A minute that is not a multiple of 15, so only the failure rule is under test.
    const at = Math.ceil(Date.now() / 900_000) * 900_000 + 7 * 60_000;
    const now = Math.floor(at / 1000);
    const ev = await newEvent(owner, c.slug, "Starved night", now + 600);
    const bad = randomAddress();
    await env.DB.batch([
      addMember(c.id, bad),
      env.DB.prepare(
        "INSERT INTO event_rsvps (event_id, wallet, created_at) VALUES (?1, ?2, 1)",
      ).bind(ev.id, bad),
      env.DB.prepare("UPDATE community_events SET reminded_at = 1 WHERE id != ?1").bind(ev.id),
      env.DB.prepare("UPDATE community_announcements SET notified_at = 1"),
      env.DB.prepare("DELETE FROM community_job_state WHERE name LIKE 'stats:%'"),
    ]);
    await breakWallet(bad);
    const passAt = () =>
      env.DB.prepare(
        "SELECT value FROM community_job_state WHERE name IN ('stats:pass_at', 'stats:cursor')",
      ).first();
    const asked: string[] = [];
    const real = boardEngine.ready;
    boardEngine.ready = () => {
      asked.push("ready");
      return false;
    };
    try {
      await communitiesJob.run(env, ctx, at);
      expect(await passAt()).not.toBeNull();
      expect(asked).toEqual([]); // minute 7: the feeder is not due
      await env.DB.prepare("DELETE FROM community_job_state WHERE name LIKE 'stats:%'").run();
      await communitiesJob.run(env, ctx, at + 60_000 * 3); // minute 10: feeder due, the send fails again
      expect(await passAt()).not.toBeNull();
      expect(asked).toEqual(["ready"]);
    } finally {
      boardEngine.ready = real;
    }
    // The second failure skipped the wallet, so the reminder is finished too.
    const done = await env.DB.prepare("SELECT reminded_at FROM community_events WHERE id = ?1")
      .bind(ev.id)
      .first<Json>();
    expect(done.reminded_at).not.toBeNull();
  });

  it("a hidden or private raw wallet answers a direct invite like an unknown one", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const hidden = randomAddress();
    const priv = randomAddress();
    const unknown = randomAddress();
    await profile(hidden, "hidden", "public");
    await profile(priv, "public", "private");
    const invite = async (wallet: string) => {
      const r = await call(owner, "POST", `/communities/${c.slug}/invites/direct`, { wallet });
      return { status: r.status, body: await r.text() };
    };
    const seen = await invite(unknown);
    expect(seen.status).toBe(200);
    expect(await invite(hidden)).toEqual(seen);
    expect(await invite(priv)).toEqual(seen);
    const rows = await env.DB.prepare(
      "SELECT wallet FROM community_members WHERE community_id = ?1 AND wallet IN (?2, ?3, ?4)",
    )
      .bind(c.id, hidden, priv, unknown)
      .all<{ wallet: string }>();
    expect(rows.results.map((r) => r.wallet)).toEqual([unknown]);
  });

  it("direct invites count against the daily limit before anyone is looked up", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const { COMMUNITY_LIMITS } = await import("@safecrack/shared/communities");
    const hidden = randomAddress();
    await profile(hidden, "hidden", "public");
    let last = 200;
    for (let i = 0; i <= COMMUNITY_LIMITS.invitesPerAdminPerDay && last === 200; i++) {
      last = (
        await call(owner, "POST", `/communities/${c.slug}/invites/direct`, { wallet: hidden })
      ).status;
    }
    expect(last).toBe(429);
  });

  it("a hidden or private wallet can't be picked by raw address in requests", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner, { joinMode: "request" });
    const askers = [await signIn({ ticket: true }), await signIn({ ticket: true })] as [User, User];
    for (const a of askers) {
      expect((await call(a, "POST", `/communities/${c.slug}/join`, {})).status).toBe(200);
    }
    await profile(askers[0].wallet, "hidden", "public");
    await profile(askers[1].wallet, "public", "private");
    const decide = async (wallet: string) =>
      (
        await res(
          await call(owner, "POST", `/communities/${c.slug}/requests`, {
            wallets: [wallet],
            action: "accept",
          }),
        )
      ).changed;
    expect(await decide(askers[0].wallet)).toBe(0);
    expect(await decide(askers[1].wallet)).toBe(0);
    // The refs the team is given still work.
    const list = await res(await call(owner, "GET", `/communities/${c.slug}/requests`));
    expect(await decide(list.requests[0].ref)).toBe(1);
  });

  it("a kicked member and an archived community lose board access at once, with no cache wait", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner, { visibility: "private", joinMode: "invite" });
    const m = await signIn();
    await env.DB.batch([addMember(c.id, m.wallet)]);
    const scope = `community:${c.id}`;
    await env.DB.prepare(
      "INSERT INTO board_meta (scope, period_key, computed_at, row_count) VALUES (?1, 'all', 1, 0)",
    )
      .bind(scope)
      .run();
    const board = (u: User) => lb(`/api/v1/leaderboards/${scope}/all`, { cookie: u.cookie });
    expect((await board(m)).status).toBe(200);
    // Straight to the database: nothing clears an isolate cache.
    await env.DB.prepare(
      "UPDATE community_members SET status = 'banned' WHERE community_id = ?1 AND wallet = ?2",
    )
      .bind(c.id, m.wallet)
      .run();
    expect((await board(m)).status).toBe(404);

    const d = await makeCommunity(await creator());
    const dScope = `community:${d.id}`;
    const reader = await signIn();
    await env.DB.prepare(
      "INSERT INTO board_meta (scope, period_key, computed_at, row_count) VALUES (?1, 'all', 1, 0)",
    )
      .bind(dScope)
      .run();
    const dBoard = () => lb(`/api/v1/leaderboards/${dScope}/all`, { cookie: reader.cookie });
    expect((await dBoard()).status).toBe(200);
    await env.DB.prepare("UPDATE communities SET archived_at = 1 WHERE id = ?1").bind(d.id).run();
    expect((await dBoard()).status).toBe(404);
  });

  it("the scope policy sees a kick straight away", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner, { visibility: "private", joinMode: "invite" });
    const m = await signIn();
    await env.DB.batch([addMember(c.id, m.wallet)]);
    const { communityPolicy } = await import("../src/communities/policy");
    expect(await communityPolicy.canRead(env, m.wallet, c.id)).toBe(true);
    expect((await communityPolicy.canPost(env, m.wallet, c.id, "post")).ok).toBe(true);
    expect(await communityPolicy.roleOf(env, m.wallet, c.id)).toBe("member");
    await env.DB.prepare(
      "UPDATE community_members SET status = 'banned' WHERE community_id = ?1 AND wallet = ?2",
    )
      .bind(c.id, m.wallet)
      .run();
    expect(await communityPolicy.canRead(env, m.wallet, c.id)).toBe(false);
    expect((await communityPolicy.canPost(env, m.wallet, c.id, "post")).ok).toBe(false);
    expect(await communityPolicy.roleOf(env, m.wallet, c.id)).toBeNull();
  });

  it("RSVP delete takes the count down once, and a second delete changes nothing", async () => {
    const owner = await creator();
    const c = await makeCommunity(owner);
    const m = await signIn();
    await call(m, "POST", `/communities/${c.slug}/join`, {});
    const ev = await newEvent(owner, c.slug, "Delete night", nowSecs() + 3600);
    const path = `/communities/${c.slug}/events/${ev.id}/rsvp`;
    const count = async () =>
      (
        await env.DB.prepare("SELECT rsvp_count FROM community_events WHERE id = ?1")
          .bind(ev.id)
          .first<{ rsvp_count: number }>()
      )?.rsvp_count;
    expect((await call(m, "PUT", path)).status).toBe(200);
    expect((await call(m, "PUT", path)).status).toBe(200);
    expect(await count()).toBe(1);
    expect((await call(m, "DELETE", path)).status).toBe(200);
    expect(await count()).toBe(0);
    expect((await call(m, "DELETE", path)).status).toBe(200);
    expect(await count()).toBe(0);
  });
});
