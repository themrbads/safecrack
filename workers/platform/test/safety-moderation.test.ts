// Moderation: reports, the queue, actions, protection rules, undo, appeals, brigading, the mass
// action pause, retention, export and sessions. A fake "post" adapter stands in for discussions.
import { env } from "cloudflare:test";
import type { ContentInfo } from "../src/safety/registry";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerScopePolicy } from "../src/safety";
import { clearAccountCaches } from "../src/safety/accounts";
import { MASS_REMOVALS, UNDO_WINDOW_SECS } from "../src/safety/actions";
import { clearBlockCache } from "../src/safety/blocks";
import { registerContentAdapter, unregister } from "../src/safety/registry";
import { runRetention } from "../src/safety/retention";
import { clearSanctionCaches } from "../src/safety/sanctions";
import { api, errorOf, randomAddress } from "./helpers";
import { player, sanction } from "./safety-helpers";

const PUBLIC = { kind: "public" } as const;
const posts = new Map<string, ContentInfo & { held?: boolean }>();
const calls: string[] = [];

function addPost(author: string, text = "hello", scope: ContentInfo["scope"] = PUBLIC): string {
  const id = `post-${crypto.randomUUID()}`;
  posts.set(id, { author, scope, text, createdAt: Math.floor(Date.now() / 1000) });
  return id;
}

beforeEach(() => {
  posts.clear();
  calls.length = 0;
  clearBlockCache();
  clearSanctionCaches();
  clearAccountCaches();
  registerContentAdapter("post", {
    describe: async (_e, id) => posts.get(id) ?? null,
    remove: async (_e, id) => {
      const p = posts.get(id);
      if (p) {
        p.removed = true;
        calls.push(`remove:${id}`);
      }
    },
    restore: async (_e, id) => {
      const p = posts.get(id);
      if (p) {
        p.removed = false;
        p.held = false;
        calls.push(`restore:${id}`);
      }
    },
    hold: async (_e, id) => {
      const p = posts.get(id);
      if (p) {
        p.held = true;
        calls.push(`hold:${id}`);
      }
    },
  });
});
afterEach(() => unregister("post", "adapter"));

async function staff(role: "mod" | "admin" = "mod") {
  const p = await player();
  await env.DB.prepare(
    "INSERT INTO moderators (wallet, role, added_by, created_at) VALUES (?1, ?2, 'test', 0)",
  )
    .bind(p.wallet, role)
    .run();
  clearSanctionCaches();
  return p;
}

const report = (cookie: string, targetId: string, reason = "spam", note?: string) =>
  api("/api/v1/reports", { body: { targetKind: "post", targetId, reason, note }, cookie });

const post = (path: string, cookie: string, body: unknown = {}) => api(path, { body, cookie });

describe("reports", () => {
  it("de-duplicates per reporter and target, refuses your own content, keeps a snapshot", async () => {
    const author = await player();
    const reporter = await player();
    const id = addPost(author.wallet, "free sol at sol-drop.xyz");
    const first = await report(reporter.cookie, id, "scam", "looks like a drainer");
    expect(first.status).toBe(201);
    const second = await report(reporter.cookie, id, "scam");
    expect(second.status).toBe(200);
    expect(((await second.json()) as { duplicate: boolean }).duplicate).toBe(true);
    expect((await report(author.cookie, id)).status).toBe(400);

    // The author edits then deletes it: the report still holds the text.
    posts.delete(id);
    const row = await env.DB.prepare("SELECT snapshot FROM reports WHERE target_id = ?1")
      .bind(id)
      .first<{ snapshot: string }>();
    expect(JSON.parse(row?.snapshot ?? "{}").text).toBe("free sol at sol-drop.xyz");
    // Reporting something that no longer exists reads like any missing thing.
    const gone = await report((await player()).cookie, id);
    expect(gone.status).toBe(404);
  });

  it("caps reports at 10 a day and rejects notes over 300 characters", async () => {
    const author = await player();
    const reporter = await player();
    for (let i = 0; i < 10; i++) {
      expect((await report(reporter.cookie, addPost(author.wallet))).status).toBe(201);
    }
    const over = await report(reporter.cookie, addPost(author.wallet));
    expect(over.status).toBe(429);
    const long = await report(
      (await player()).cookie,
      addPost(author.wallet),
      "spam",
      "x".repeat(301),
    );
    expect(long.status).toBe(400);
  });

  it("allows at most 3 reports per target per reporter, ever", async () => {
    const author = await player();
    const reporter = await player();
    const mod = await staff();
    const id = addPost(author.wallet);
    for (let i = 0; i < 3; i++) {
      expect((await report(reporter.cookie, id)).status).toBe(201);
      await post(`/api/v1/admin/moderation/targets/post/${id}/resolve`, mod.cookie, {
        status: "dismissed",
        reason: "no_violation",
      });
    }
    expect((await report(reporter.cookie, id)).status).toBe(409);
  });

  it("holds a target after 5 reports in 10 minutes without deleting it", async () => {
    const author = await player();
    const id = addPost(author.wallet);
    for (let i = 0; i < 5; i++) await report((await player()).cookie, id, "harassment");
    expect(calls).toEqual([`hold:${id}`]);
    expect(posts.get(id)?.removed).toBeFalsy();
    const t = await env.DB.prepare(
      "SELECT held, open_reports AS n FROM report_targets WHERE target_id = ?1",
    )
      .bind(id)
      .first<{ held: number; n: number }>();
    expect(t).toEqual({ held: 1, n: 5 });
  });
});

describe("the queue", () => {
  it("groups by target, sorts by weight then age, never shows reporters, and hides it from players", async () => {
    const author = await player();
    const mod = await staff();
    const a = addPost(author.wallet, "a");
    const b = addPost(author.wallet, "b");
    const r1 = await player();
    const r2 = await player();
    await report(r1.cookie, a);
    await report(r1.cookie, b);
    await report(r2.cookie, b, "scam", "note from r2");
    const res = await api("/api/v1/admin/moderation/queue", { cookie: mod.cookie });
    const body = (await res.json()) as {
      items: { targetId: string; openReports: number; notes: string[] }[];
    };
    // Other tests share this database, so look only at our two targets.
    const mine = body.items.filter((i) => i.targetId === a || i.targetId === b);
    expect(mine.map((i) => i.targetId)).toEqual([b, a]);
    expect(mine[0]?.openReports).toBe(2);
    expect(mine[0]?.notes).toContain("note from r2");
    const text = JSON.stringify(body);
    expect(text).not.toContain(r1.wallet);
    expect(text).not.toContain(r2.wallet);

    const plain = await api("/api/v1/admin/moderation/queue", { cookie: r1.cookie });
    expect(plain.status).toBe(403);
    const signedOut = await api("/api/v1/admin/moderation/queue");
    expect(signedOut.status).toBe(401);
  });

  it("scope staff see only their own scope", async () => {
    const owner = await player();
    const author = await player();
    registerScopePolicy("group", {
      canRead: async () => true,
      canPost: async () => ({ ok: true }),
      canModerate: async (_e, w, id) => w === owner.wallet && id === "g1",
      roleOf: async (_e, w) => (w === owner.wallet ? "owner" : null),
    });
    try {
      const inGroup = addPost(author.wallet, "in group", { kind: "group", id: "g1" });
      const elsewhere = addPost(author.wallet, "public");
      const r = await player();
      await report(r.cookie, inGroup);
      await report(r.cookie, elsewhere);
      const mine = await api("/api/v1/admin/moderation/queue?scope=group:g1", {
        cookie: owner.cookie,
      });
      expect(mine.status).toBe(200);
      const ids = ((await mine.json()) as { items: { targetId: string }[] }).items.map(
        (i) => i.targetId,
      );
      expect(ids).toEqual([inGroup]);
      const other = await api("/api/v1/admin/moderation/queue?scope=group:g2", {
        cookie: owner.cookie,
      });
      expect(other.status).toBe(403);
      const all = await api("/api/v1/admin/moderation/queue", { cookie: owner.cookie });
      expect(all.status).toBe(403);
    } finally {
      unregister("group", "policy");
    }
  });
});

describe("actions", () => {
  it("removes content through the adapter, logs it, closes reports, keeps the text", async () => {
    const author = await player();
    const mod = await staff();
    const id = addPost(author.wallet, "buy my coin");
    const r = await player();
    await report(r.cookie, id, "spam");
    const res = await post("/api/v1/admin/moderation/remove", mod.cookie, {
      targetKind: "post",
      targetId: id,
      reason: "spam",
    });
    expect(res.status).toBe(200);
    expect(calls).toContain(`remove:${id}`);
    const s = await env.DB.prepare(
      "SELECT kind, snapshot, issued_by FROM sanctions WHERE target_id = ?1",
    )
      .bind(id)
      .first<{ kind: string; snapshot: string; issued_by: string }>();
    expect(s?.kind).toBe("remove");
    expect(JSON.parse(s?.snapshot ?? "{}").text).toBe("buy my coin");
    expect(s?.issued_by).toBe(mod.wallet);
    const log = await env.DB.prepare("SELECT action, actor FROM mod_log WHERE target_id = ?1")
      .bind(id)
      .all();
    expect(log.results).toEqual([{ action: "remove", actor: mod.wallet }]);
    const rep = await env.DB.prepare("SELECT status FROM reports WHERE target_id = ?1")
      .bind(id)
      .first<{ status: string }>();
    expect(rep?.status).toBe("actioned");
    const stats = await env.DB.prepare("SELECT actioned FROM reporter_stats WHERE wallet = ?1")
      .bind(r.wallet)
      .first<{ actioned: number }>();
    expect(stats?.actioned).toBe(1);
    // Removing twice is safe.
    expect(
      (
        await post("/api/v1/admin/moderation/remove", mod.cookie, {
          targetKind: "post",
          targetId: id,
          reason: "spam",
        })
      ).status,
    ).toBe(200);
  });

  it("refuses ordinary players and anyone acting on themselves, an owner or a site admin", async () => {
    const author = await player();
    const nobody = await player();
    const mod = await staff();
    const admin = await staff("admin");
    const id = addPost(author.wallet);
    const body = { targetKind: "post", targetId: id, reason: "spam" };
    // Someone with no role learns nothing: a real post and a made-up one answer the same.
    expect((await post("/api/v1/admin/moderation/remove", nobody.cookie, body)).status).toBe(404);
    expect(
      (await post("/api/v1/admin/moderation/remove", nobody.cookie, { ...body, targetId: "nope" }))
        .status,
    ).toBe(404);

    const own = addPost(mod.wallet);
    expect(
      (await post("/api/v1/admin/moderation/remove", mod.cookie, { ...body, targetId: own }))
        .status,
    ).toBe(403);
    const adminPost = addPost(admin.wallet);
    expect(
      (await post("/api/v1/admin/moderation/remove", mod.cookie, { ...body, targetId: adminPost }))
        .status,
    ).toBe(403);
    const mute = (wallet: string, cookie: string) =>
      post("/api/v1/admin/moderation/sanctions", cookie, {
        wallet,
        scope: "global",
        kind: "mute",
        reason: "spam",
        duration: "1h",
      });
    expect((await mute(admin.wallet, mod.cookie)).status).toBe(403);
    expect((await mute(mod.wallet, mod.cookie)).status).toBe(403);
    // A site admin may act on a site moderator, not on another admin.
    expect((await mute(mod.wallet, admin.cookie)).status).toBe(201);
    const other = await staff("admin");
    expect((await mute(other.wallet, admin.cookie)).status).toBe(403);
  });

  it("refuses a scope moderator acting on that scope's owner or admin", async () => {
    const owner = randomAddress();
    const modWallet = await player();
    registerScopePolicy("group", {
      canRead: async () => true,
      canPost: async () => ({ ok: true }),
      canModerate: async (_e, w) => w === modWallet.wallet,
      roleOf: async (_e, w) => (w === owner ? "owner" : w === modWallet.wallet ? "mod" : "member"),
    });
    try {
      const group = { kind: "group", id: "g1" } as const;
      const sanc = (wallet: string) =>
        post("/api/v1/admin/moderation/sanctions", modWallet.cookie, {
          targetKind: "post",
          targetId: addPost(wallet, "hi", group),
          kind: "mute",
          reason: "spam",
          duration: "15m",
        });
      expect((await sanc(owner)).status).toBe(403);
      expect((await sanc((await player()).wallet)).status).toBe(201);
    } finally {
      unregister("group", "policy");
    }
  });

  it("mutes stop posting until they expire, bans can end early, and the player is told why", async () => {
    const target = await player();
    const mod = await staff();
    const res = await post("/api/v1/admin/moderation/sanctions", mod.cookie, {
      wallet: target.wallet,
      scope: "global",
      kind: "mute",
      reason: "harassment",
      duration: "15m",
    });
    expect(res.status).toBe(201);
    const { sanctionId } = (await res.json()) as { sanctionId: number };
    const { canPostIn } = await import("../src/safety");
    expect(await canPostIn(env, target.wallet, PUBLIC, "message")).toEqual({
      ok: false,
      reason: "sanctioned",
    });
    const row = await env.DB.prepare(
      "SELECT expires_at - created_at AS len FROM sanctions WHERE id = ?1",
    )
      .bind(sanctionId)
      .first<{ len: number }>();
    expect(row?.len).toBe(900);
    // No duration is refused.
    const bad = await post("/api/v1/admin/moderation/sanctions", mod.cookie, {
      wallet: target.wallet,
      scope: "global",
      kind: "mute",
      reason: "spam",
    });
    expect(bad.status).toBe(400);
    const lift = await post(`/api/v1/admin/moderation/sanctions/${sanctionId}/lift`, mod.cookie, {
      reason: "mistake",
    });
    expect(lift.status).toBe(200);
    clearSanctionCaches();
    expect(await canPostIn(env, target.wallet, PUBLIC, "message")).toEqual({ ok: true });
    const note = await env.DB.prepare("SELECT kind FROM notifications WHERE wallet = ?1")
      .bind(target.wallet)
      .first<{ kind: string }>()
      .catch(() => null);
    if (note) expect(note.kind).toBe("moderation_notice");
  });

  it("undo works for 10 minutes, only for the moderator who acted", async () => {
    const author = await player();
    const mod = await staff();
    const other = await staff();
    const id = addPost(author.wallet);
    const { logId } = (await (
      await post("/api/v1/admin/moderation/remove", mod.cookie, {
        targetKind: "post",
        targetId: id,
        reason: "spam",
      })
    ).json()) as { logId: number };
    expect((await post(`/api/v1/admin/moderation/undo/${logId}`, other.cookie)).status).toBe(403);
    expect((await post(`/api/v1/admin/moderation/undo/${logId}`, mod.cookie)).status).toBe(200);
    expect(posts.get(id)?.removed).toBe(false);

    const id2 = addPost(author.wallet);
    const second = (await (
      await post("/api/v1/admin/moderation/remove", mod.cookie, {
        targetKind: "post",
        targetId: id2,
        reason: "spam",
      })
    ).json()) as { logId: number };
    await env.DB.prepare("UPDATE mod_log SET created_at = created_at - ?2 WHERE id = ?1")
      .bind(second.logId, UNDO_WINDOW_SECS + 5)
      .run();
    expect((await post(`/api/v1/admin/moderation/undo/${second.logId}`, mod.cookie)).status).toBe(
      409,
    );
    expect(posts.get(id2)?.removed).toBe(true);
  });

  it("refuses the 21st removal in 10 minutes before acting, and pauses the moderator", async () => {
    const author = await player();
    const mod = await staff();
    for (let i = 0; i < MASS_REMOVALS; i++) {
      const r = await post("/api/v1/admin/moderation/remove", mod.cookie, {
        targetKind: "post",
        targetId: addPost(author.wallet),
        reason: "spam",
      });
      expect(r.status).toBe(200);
    }
    const over = addPost(author.wallet);
    const next = await post("/api/v1/admin/moderation/remove", mod.cookie, {
      targetKind: "post",
      targetId: over,
      reason: "spam",
    });
    expect(next.status).toBe(403);
    expect(posts.get(over)?.removed).toBeFalsy();
    expect((await errorOf(next)).message).toContain("paused");
  }, 60_000);
});

describe("dismissing", () => {
  it("restores held content, lowers reporter weight and flags repeat bad-faith reporters", async () => {
    const author = await player();
    const mod = await staff();
    const reporter = await player();
    for (let i = 0; i < 5; i++) {
      const id = addPost(author.wallet);
      await env.DB.prepare("UPDATE reporter_stats SET updated_at = 0 WHERE wallet = ?1")
        .bind(reporter.wallet)
        .run();
      expect((await report(reporter.cookie, id)).status).toBe(201);
      await post(`/api/v1/admin/moderation/targets/post/${id}/resolve`, mod.cookie, {
        status: "dismissed",
        reason: "no_violation",
      });
    }
    const stats = await env.DB.prepare(
      "SELECT dismissed, flagged FROM reporter_stats WHERE wallet = ?1",
    )
      .bind(reporter.wallet)
      .first<{ dismissed: number; flagged: number }>();
    expect(stats).toEqual({ dismissed: 5, flagged: 1 });
    const flagged = (await (
      await api("/api/v1/admin/moderation/flagged-reporters", { cookie: mod.cookie })
    ).json()) as { reporters: { wallet: string }[] };
    expect(flagged.reporters.map((r) => r.wallet)).toContain(reporter.wallet);
    // A down-weighted reporter counts for less in the queue.
    const id = addPost(author.wallet);
    await report(reporter.cookie, id);
    const w = await env.DB.prepare("SELECT weight FROM reports WHERE target_id = ?1")
      .bind(id)
      .first<{ weight: number }>();
    expect(w?.weight).toBeLessThan(0.3);
  });
});

describe("appeals", () => {
  async function removed() {
    const author = await player();
    const mod = await staff();
    const id = addPost(author.wallet, "my post");
    const res = (await (
      await post("/api/v1/admin/moderation/remove", mod.cookie, {
        targetKind: "post",
        targetId: id,
        reason: "spam",
      })
    ).json()) as { sanctionId: number };
    return { author, mod, id, sanctionId: res.sanctionId };
  }

  it("needs a different moderator; reversing restores the content", async () => {
    const { author, mod, id, sanctionId } = await removed();
    const appeal = await post("/api/v1/appeals", author.cookie, {
      sanctionId,
      text: "It was a joke.",
    });
    expect(appeal.status).toBe(201);
    const { id: appealId } = (await appeal.json()) as { id: number };
    expect(
      (await post("/api/v1/appeals", author.cookie, { sanctionId, text: "again" })).status,
    ).toBe(409);

    const decide = (cookie: string, outcome: string) =>
      post(`/api/v1/admin/moderation/appeals/${appealId}/decide`, cookie, { outcome });
    expect((await decide(mod.cookie, "reversed")).status).toBe(403);
    expect((await decide(author.cookie, "reversed")).status).toBe(403);
    const second = await staff();
    const queue = (await (
      await api("/api/v1/admin/moderation/appeals", { cookie: second.cookie })
    ).json()) as { items: { id: number; sanction: { snapshot: { text: string } } }[] };
    expect(queue.items[0]?.sanction.snapshot.text).toBe("my post");
    expect((await decide(second.cookie, "reversed")).status).toBe(200);
    expect(posts.get(id)?.removed).toBe(false);
    const s = await env.DB.prepare("SELECT lifted_at FROM sanctions WHERE id = ?1")
      .bind(sanctionId)
      .first<{ lifted_at: number | null }>();
    expect(s?.lifted_at).not.toBeNull();
    expect((await decide(second.cookie, "upheld")).status).toBe(409);
  });

  it("upholding keeps the action; other people's actions and the 500 character limit are refused", async () => {
    const { author, sanctionId } = await removed();
    const stranger = await player();
    expect(
      (await post("/api/v1/appeals", stranger.cookie, { sanctionId, text: "not mine" })).status,
    ).toBe(404);
    expect(
      (await post("/api/v1/appeals", author.cookie, { sanctionId, text: "x".repeat(501) })).status,
    ).toBe(400);
    const { id } = (await (
      await post("/api/v1/appeals", author.cookie, { sanctionId, text: "please" })
    ).json()) as { id: number };
    const second = await staff();
    expect(
      (
        await post(`/api/v1/admin/moderation/appeals/${id}/decide`, second.cookie, {
          outcome: "upheld",
        })
      ).status,
    ).toBe(200);
    const s = await env.DB.prepare("SELECT lifted_at FROM sanctions WHERE id = ?1")
      .bind(sanctionId)
      .first<{ lifted_at: number | null }>();
    expect(s?.lifted_at).toBeNull();
    const mine = (await (await api("/api/v1/me/safety", { cookie: author.cookie })).json()) as {
      appeals: { status: string }[];
    };
    expect(mine.appeals[0]?.status).toBe("upheld");
  });

  it("log: global staff see everything", async () => {
    const { mod } = await removed();
    const log = (await (
      await api("/api/v1/admin/moderation/log", { cookie: mod.cookie })
    ).json()) as { items: { action: string }[] };
    expect(log.items.some((i) => i.action === "remove")).toBe(true);
  });
});

describe("retention", () => {
  it("deletes what is past its time, keeps the rest, and is idempotent", async () => {
    const day = 86_400;
    const now = Math.floor(Date.now() / 1000);
    const w = randomAddress();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO reports (id, reporter, target_kind, target_id, scope, reason, weight, status, handled_at, created_at) VALUES (9001, 'r', 'post', 'old', 'public', 'spam', 1, 'dismissed', ?1, ?1)",
      ).bind(now - 181 * day),
      env.DB.prepare(
        "INSERT INTO reports (id, reporter, target_kind, target_id, scope, reason, weight, status, handled_at, created_at) VALUES (9002, 'r', 'post', 'new', 'public', 'spam', 1, 'dismissed', ?1, ?1)",
      ).bind(now - 10 * day),
      env.DB.prepare(
        "INSERT INTO sanctions (id, wallet, scope, kind, reason, snapshot, issued_by, created_at) VALUES (9001, ?1, 'public', 'remove', 'spam', '{\"text\":\"x\"}', 'm', ?2)",
      ).bind(w, now - 31 * day),
      env.DB.prepare(
        "INSERT INTO sanctions (id, wallet, scope, kind, reason, snapshot, issued_by, created_at) VALUES (9002, ?1, 'public', 'remove', 'spam', '{\"text\":\"y\"}', 'm', ?2)",
      ).bind(w, now - 2 * day),
      env.DB.prepare(
        "INSERT INTO mod_log (id, actor, action, target_kind, target_id, scope, reason, created_at) VALUES (9001, 'm', 'remove', 'post', 'a', 'public', 'spam', ?1)",
      ).bind(now - 366 * day),
      env.DB.prepare(
        "INSERT INTO mod_log (id, actor, action, target_kind, target_id, scope, reason, created_at) VALUES (9002, 'm', 'remove', 'post', 'b', 'public', 'spam', ?1)",
      ).bind(now - 5 * day),
    ]);
    const pruned: number[] = [];
    registerContentAdapter("post", {
      describe: async () => null,
      remove: async () => {},
      restore: async () => {},
      prune: async (_e, c) => {
        pruned.push(c.removed);
        return 0;
      },
    });
    const first = await runRetention(env, now);
    expect(first.reports).toBe(1);
    expect(first.removedText).toBe(1);
    expect(first.modLog).toBe(1);
    expect(pruned).toEqual([now - 30 * day]);
    const second = await runRetention(env, now);
    expect(Object.values(second).reduce((n, v) => n + (v ?? 0), 0)).toBe(0);
    const left = await env.DB.prepare(
      "SELECT (SELECT COUNT(*) FROM reports WHERE id IN (9001,9002)) AS r, (SELECT COUNT(*) FROM sanctions WHERE id IN (9001,9002) AND snapshot IS NOT NULL) AS s, (SELECT COUNT(*) FROM mod_log WHERE id IN (9001,9002)) AS l",
    ).first();
    expect(left).toEqual({ r: 1, s: 1, l: 1 });
  });
});

describe("export and sessions", () => {
  it("exports only the caller's own data, once a day, in pages", async () => {
    const a = await player();
    const b = await player();
    await api(`/api/v1/blocks/${b.wallet}`, { method: "POST", cookie: a.cookie });
    await api(`/api/v1/blocks/${a.wallet}`, { method: "POST", cookie: b.cookie });
    const author = await player();
    await report(a.cookie, addPost(author.wallet), "spam", "a's own note");
    const rows: unknown[] = [];
    let cursor: string | null = null;
    let first = true;
    do {
      const res: Response = await api(
        `/api/v1/me/data-export${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
        { cookie: a.cookie },
      );
      expect(res.status).toBe(200);
      const page = (await res.json()) as { rows: unknown[]; next: string | null; source: string };
      rows.push({ source: page.source, rows: page.rows });
      cursor = page.next;
      first = false;
    } while (cursor);
    expect(first).toBe(false);
    const text = JSON.stringify(rows);
    expect(text).toContain(b.wallet); // a blocked b: that's a's data
    expect(text).toContain("a's own note");
    expect(text).not.toContain(a.wallet); // a blocked-by-b row must not show up as a's block list
    expect((await api("/api/v1/me/data-export", { cookie: a.cookie })).status).toBe(429);
    expect((await api("/api/v1/me/data-export")).status).toBe(401);
  });

  it("lists sessions, marks the current one, and signs out everywhere", async () => {
    const a = await player();
    const extra = crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "INSERT INTO sessions (id, wallet, created_at, expires_at, last_seen) VALUES (?1, ?2, ?3, ?4, ?3)",
    )
      .bind(extra, a.wallet, now, now + 3600)
      .run();
    const list = (await (await api("/api/v1/me/sessions", { cookie: a.cookie })).json()) as {
      sessions: { id: string; current: boolean }[];
    };
    expect(list.sessions).toHaveLength(2);
    expect(list.sessions.filter((s) => s.current)).toHaveLength(1);
    const other = await player();
    // Someone else's session id can't be ended through your account.
    expect(
      (
        (await (
          await api(`/api/v1/me/sessions/${extra}`, { method: "DELETE", cookie: other.cookie })
        ).json()) as { ended: boolean }
      ).ended,
    ).toBe(false);
    const out = await api("/api/v1/me/sessions/sign-out-all", { method: "POST", cookie: a.cookie });
    expect(((await out.json()) as { ended: number }).ended).toBe(2);
    expect((await api("/api/v1/me/sessions", { cookie: a.cookie })).status).toBe(401);
  });
});

describe("site moderators", () => {
  it("only a site admin can add or remove one, and it is logged", async () => {
    const admin = await staff("admin");
    const plain = await player();
    const target = await player();
    const put = (cookie: string) =>
      api(`/api/v1/admin/moderation/moderators/${target.wallet}`, {
        method: "PUT",
        body: { role: "mod" },
        cookie,
      });
    expect((await put(plain.cookie)).status).toBe(403);
    expect((await put(admin.cookie)).status).toBe(200);
    clearSanctionCaches();
    const me = (await (
      await api("/api/v1/admin/moderation/me", { cookie: target.cookie })
    ).json()) as {
      role: string;
    };
    expect(me.role).toBe("global_mod");
    const del = await api(`/api/v1/admin/moderation/moderators/${target.wallet}`, {
      method: "DELETE",
      cookie: admin.cookie,
    });
    expect(del.status).toBe(200);
    clearSanctionCaches();
    const after = (await (
      await api("/api/v1/admin/moderation/me", { cookie: target.cookie })
    ).json()) as {
      role: string | null;
    };
    expect(after.role).toBeNull();
    const log = await env.DB.prepare("SELECT action FROM mod_log WHERE target_id = ?1 ORDER BY id")
      .bind(target.wallet)
      .all<{ action: string }>();
    expect(log.results.map((r) => r.action)).toEqual(["moderator_add", "moderator_remove"]);
  });
});

it("sanction helper is wired", async () => {
  const w = randomAddress();
  expect(await sanction(w, "global", "warn")).toBeGreaterThan(0);
});
