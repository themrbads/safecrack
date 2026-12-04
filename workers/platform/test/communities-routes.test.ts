// Communities API: create limits, membership, roles, invites, events, announcements, discovery,
// stats and the leaderboard feeder, plus the failure paths (double submit, expired invite,
// banned user, flag off).
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { boardEngine } from "../src/communities/deps";
import { runAnnouncementFanout, runEventReminders } from "../src/communities/events";
import { resetAccessCache } from "../src/communities/policy";
import { BOARD_DAILY_CAP, runBoardFeeder, runStatsRollup } from "../src/communities/stats";
import { api, errorOf, newWallet, randomAddress, signText } from "./helpers";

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
    const p = await signIn();
    const j = await call(p, "POST", `/communities/${c.slug}/join`, {});
    expect((await res(j)).status).toBe("pending");
    expect((await recount(c.id)).pending_count).toBe(1);
    // Not a team member: refused.
    expect((await call(p, "GET", `/communities/${c.slug}/requests`)).status).toBe(403);
    const list = await res(await call(owner, "GET", `/communities/${c.slug}/requests`));
    expect(list.requests).toHaveLength(1);
    const ref = list.requests[0].ref as string;
    expect(JSON.stringify(list)).not.toContain(p.wallet.slice(0, 12) + "x");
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
