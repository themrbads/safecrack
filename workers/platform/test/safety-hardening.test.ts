// Hardening after the PR #38 review: report abuse limits, queue paging, wallet privacy, self
// protection, export cursors, atomic and idempotent actions, appeal window and ordering.
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerScopePolicy } from "../src/safety";
import { clearAccountCaches } from "../src/safety/accounts";
import { issueSanction, removeContent } from "../src/safety/actions";
import { decideAppeal } from "../src/safety/appeals";
import { clearBlockCache } from "../src/safety/blocks";
import { encodeCursor, QUEUE_PAGE } from "../src/safety/reports";
import {
  type ContentInfo,
  registerContentAdapter,
  scopePolicy,
  unregister,
} from "../src/safety/registry";
import { forStaff, refOf } from "../src/safety/redact";
import { runRetention } from "../src/safety/retention";
import { adminWallets, clearSanctionCaches } from "../src/safety/sanctions";
import { spendBudget } from "../src/lib/rate-limit";
import { api, randomAddress } from "./helpers";
import { player } from "./safety-helpers";

const PUBLIC = { kind: "public" } as const;
const GROUP = { kind: "group", id: "gh1" } as const;
const posts = new Map<string, ContentInfo>();
const calls: string[] = [];
let holdWorks = true;

function addPost(author: string, text = "hello", scope: ContentInfo["scope"] = PUBLIC): string {
  const id = `post-${crypto.randomUUID()}`;
  posts.set(id, { author, scope, text, createdAt: Math.floor(Date.now() / 1000) });
  return id;
}

beforeEach(() => {
  posts.clear();
  calls.length = 0;
  holdWorks = true;
  clearBlockCache();
  clearSanctionCaches();
  clearAccountCaches();
  registerContentAdapter("post", {
    describe: async (_e, id) => posts.get(id) ?? null,
    remove: async (_e, id) => {
      const p = posts.get(id);
      if (p) p.removed = true;
      calls.push(`remove:${id}`);
    },
    restore: async (_e, id) => {
      const p = posts.get(id);
      if (p) {
        p.removed = false;
        p.held = false;
      }
      calls.push(`restore:${id}`);
    },
    hold: async (_e, id) => {
      if (!holdWorks) throw new Error("adapter down");
      const p = posts.get(id);
      if (p) p.held = true;
      calls.push(`hold:${id}`);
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

const report = (cookie: string, targetId: string, reason = "spam") =>
  api("/api/v1/reports", { body: { targetKind: "post", targetId, reason }, cookie });
const post = (path: string, cookie: string, body: unknown = {}) => api(path, { body, cookie });
const openRows = (id: string) =>
  env.DB.prepare("SELECT COUNT(*) AS n FROM reports WHERE target_id = ?1 AND status = 'open'")
    .bind(id)
    .first<{ n: number }>();

describe("report abuse limits", () => {
  it("parallel reports from one wallet make one open report and count once", async () => {
    const author = await player();
    const reporter = await player();
    const id = addPost(author.wallet);
    const results = await Promise.all(Array.from({ length: 6 }, () => report(reporter.cookie, id)));
    expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    expect(results.filter((r) => r.status === 201).length).toBe(1);
    expect((await openRows(id))?.n).toBe(1);
    const t = await env.DB.prepare(
      "SELECT open_reports AS n, held FROM report_targets WHERE target_id = ?1",
    )
      .bind(id)
      .first<{ n: number; held: number }>();
    expect(t).toEqual({ n: 1, held: 0 });
    expect(calls).toEqual([]);
  });

  it("4 reporters don't hold; the 5th distinct one does", async () => {
    const author = await player();
    const id = addPost(author.wallet);
    for (let i = 0; i < 4; i++) await report((await player()).cookie, id, "harassment");
    expect(calls).toEqual([]);
    await report((await player()).cookie, id, "harassment");
    expect(calls).toEqual([`hold:${id}`]);
  });

  it("flagged reporters don't count towards a hold", async () => {
    const author = await player();
    const id = addPost(author.wallet);
    const bad = [];
    for (let i = 0; i < 5; i++) bad.push(await player());
    for (const b of bad) {
      await env.DB.prepare(
        "INSERT INTO reporter_stats (wallet, actioned, dismissed, flagged, updated_at) VALUES (?1, 0, 9, 1, 0)",
      )
        .bind(b.wallet)
        .run();
      await report(b.cookie, id, "spam");
    }
    expect(calls).toEqual([]);
    // Five trusted reporters still hold it.
    for (let i = 0; i < 5; i++) await report((await player()).cookie, id, "spam");
    expect(calls).toEqual([`hold:${id}`]);
  });

  it("a missing adapter hold records no hold; a failing one is undone and retried later", async () => {
    const author = await player();
    holdWorks = false;
    const id = addPost(author.wallet);
    for (let i = 0; i < 5; i++) {
      expect((await report((await player()).cookie, id)).status).toBe(201);
    }
    const t = await env.DB.prepare("SELECT held FROM report_targets WHERE target_id = ?1")
      .bind(id)
      .first<{ held: number }>();
    expect(t?.held).toBe(0);
    // Adapter back: the next report holds it.
    holdWorks = true;
    await report((await player()).cookie, id);
    expect(calls).toEqual([`hold:${id}`]);

    // An adapter without `hold` never records one.
    registerContentAdapter("post", {
      describe: async (_e, i) => posts.get(i) ?? null,
      remove: async () => {},
      restore: async () => {},
    });
    const id2 = addPost(author.wallet);
    for (let i = 0; i < 5; i++) await report((await player()).cookie, id2);
    const t2 = await env.DB.prepare("SELECT held FROM report_targets WHERE target_id = ?1")
      .bind(id2)
      .first<{ held: number }>();
    expect(t2?.held).toBe(0);
  });

  it("a reporter who can't read a private scope gets 404", async () => {
    registerScopePolicy("group", {
      canRead: async () => false,
      canPost: async () => ({ ok: true }),
      canModerate: async () => false,
      roleOf: async () => null,
    });
    try {
      const author = await player();
      const id = addPost(author.wallet, "secret", GROUP);
      expect((await report((await player()).cookie, id)).status).toBe(404);
    } finally {
      unregister("group", "policy");
    }
  });
});

describe("the queue at scale", () => {
  it("pages 55 targets without binding more than 100 parameters", async () => {
    const mod = await staff();
    const now = Math.floor(Date.now() / 1000);
    const scope = `group:q${crypto.randomUUID().slice(0, 8)}`;
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < 55; i++) {
      const id = `qt-${scope}-${String(i).padStart(3, "0")}`;
      stmts.push(
        env.DB.prepare(
          `INSERT INTO report_targets (target_kind, target_id, scope, author, status, open_reports, weight, first_at, last_at)
           VALUES ('post', ?1, ?2, ?3, 'open', 1, 1, ?4, ?4)`,
        ).bind(id, scope, randomAddress(), now + i),
        env.DB.prepare(
          `INSERT INTO reports (reporter, target_kind, target_id, scope, reason, weight, created_at)
           VALUES (?1, 'post', ?2, ?3, 'spam', 1, ?4)`,
        ).bind(randomAddress(), id, scope, now),
      );
    }
    await env.DB.batch(stmts);
    type Page = {
      items: { targetId: string; reasons: Record<string, number> }[];
      next: string | null;
    };
    const get = async (cursor?: string) => {
      const q = `scope=${encodeURIComponent(scope)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res = await api(`/api/v1/admin/moderation/queue?${q}`, { cookie: mod.cookie });
      expect(res.status).toBe(200);
      return (await res.json()) as Page;
    };
    const first = await get();
    expect(first.items).toHaveLength(QUEUE_PAGE);
    expect(first.next).not.toBeNull();
    expect(first.items.every((i) => i.reasons.spam === 1)).toBe(true);
    const second = await get(first.next as string);
    expect(second.items).toHaveLength(55 - QUEUE_PAGE);
    expect(second.next).toBeNull();
    const ids = new Set([...first.items, ...second.items].map((i) => i.targetId));
    expect(ids.size).toBe(55);
  });

  it("a bad cursor is a 400, not a 500", async () => {
    const mod = await staff();
    for (const cursor of ["%%%", btoa("null"), btoa('{"w":"x"}'), btoa("[1]")]) {
      const res = await api(`/api/v1/admin/moderation/queue?cursor=${encodeURIComponent(cursor)}`, {
        cookie: mod.cookie,
      });
      expect(res.status).toBe(400);
    }
  });
});

describe("wallet privacy in staff views", () => {
  async function groupSetup() {
    const owner = await player();
    registerScopePolicy("group", {
      canRead: async () => true,
      canPost: async () => ({ ok: true }),
      canModerate: async (_e, w, id) => w === owner.wallet && id === "gh1",
      roleOf: async (_e, w) => (w === owner.wallet ? "owner" : null),
    });
    return owner;
  }

  it("community staff see opaque refs; site staff see wallets; the sanction takes the thing", async () => {
    const owner = await groupSetup();
    try {
      const author = await player();
      const site = await staff();
      const id = addPost(author.wallet, "rude", GROUP);
      await report((await player()).cookie, id, "harassment");

      const scoped = await api("/api/v1/admin/moderation/queue?scope=group:gh1", {
        cookie: owner.cookie,
      });
      const scopedText = await scoped.text();
      expect(scopedText).toContain(id);
      expect(scopedText).not.toContain(author.wallet);
      expect(scopedText).toContain("user-");

      const siteRes = await api("/api/v1/admin/moderation/queue?scope=group:gh1", {
        cookie: site.cookie,
      });
      expect(await siteRes.text()).toContain(author.wallet);

      // A wallet can't be named by community staff, even their own scope's member.
      const byWallet = await post("/api/v1/admin/moderation/sanctions", owner.cookie, {
        wallet: author.wallet,
        scope: "group:gh1",
        kind: "mute",
        reason: "harassment",
        duration: "1h",
      });
      expect(byWallet.status).toBe(403);
      const byThing = await post("/api/v1/admin/moderation/sanctions", owner.cookie, {
        targetKind: "post",
        targetId: id,
        kind: "mute",
        reason: "harassment",
        duration: "1h",
      });
      expect(byThing.status).toBe(201);
      const row = await env.DB.prepare("SELECT wallet, scope FROM sanctions WHERE id = ?1")
        .bind(((await byThing.json()) as { sanctionId: number }).sanctionId)
        .first<{ wallet: string; scope: string }>();
      expect(row).toEqual({ wallet: author.wallet, scope: "group:gh1" });

      const log = await (
        await api("/api/v1/admin/moderation/log?scope=group:gh1", { cookie: owner.cookie })
      ).text();
      expect(log).not.toContain(author.wallet);
      expect(log).toContain(owner.wallet); // your own actions stay readable to you
    } finally {
      unregister("group", "policy");
    }
  });
});

describe("protection", () => {
  it("a reported moderator can't dismiss reports about themselves", async () => {
    const mod = await staff();
    const other = await staff();
    const id = addPost(mod.wallet, "my own post");
    expect((await report((await player()).cookie, id)).status).toBe(201);
    const self = await post(`/api/v1/admin/moderation/targets/post/${id}/resolve`, mod.cookie, {
      status: "dismissed",
      reason: "no_violation",
    });
    expect(self.status).toBe(403);
    expect((await openRows(id))?.n).toBe(1);
    // Another site moderator can't either (moderators are protected from each other);
    // a site admin can.
    const peer = await post(`/api/v1/admin/moderation/targets/post/${id}/resolve`, other.cookie, {
      status: "dismissed",
      reason: "no_violation",
    });
    expect(peer.status).toBe(403);
    const admin = await staff("admin");
    const ok = await post(`/api/v1/admin/moderation/targets/post/${id}/resolve`, admin.cookie, {
      status: "dismissed",
      reason: "no_violation",
    });
    expect(ok.status).toBe(200);
  });

  it("dismissing held content restores it and clears the hold", async () => {
    const author = await player();
    const mod = await staff();
    const id = addPost(author.wallet);
    for (let i = 0; i < 5; i++) await report((await player()).cookie, id, "harassment");
    expect(posts.get(id)?.held).toBe(true);
    const res = await post(`/api/v1/admin/moderation/targets/post/${id}/resolve`, mod.cookie, {
      status: "dismissed",
      reason: "no_violation",
    });
    expect(res.status).toBe(200);
    expect(posts.get(id)?.held).toBe(false);
    expect(calls).toContain(`restore:${id}`);
    const t = await env.DB.prepare("SELECT held, status FROM report_targets WHERE target_id = ?1")
      .bind(id)
      .first<{ held: number; status: string }>();
    expect(t).toEqual({ held: 0, status: "dismissed" });
  });

  it("a scope policy without roleOf fails closed", async () => {
    const owner = await player();
    registerScopePolicy("group", {
      canRead: async () => true,
      canPost: async () => ({ ok: true }),
      canModerate: async (_e: unknown, w: string) => w === owner.wallet,
    } as unknown as Parameters<typeof registerScopePolicy>[1]);
    try {
      const id = addPost((await player()).wallet, "hi", GROUP);
      const res = await post("/api/v1/admin/moderation/sanctions", owner.cookie, {
        targetKind: "post",
        targetId: id,
        kind: "mute",
        reason: "spam",
        duration: "15m",
      });
      expect(res.status).toBe(403);
      expect(scopePolicy("group")).toBeDefined();
    } finally {
      unregister("group", "policy");
    }
  });

  it("ADMIN_WALLETS ignores spaces, empty entries and trailing commas", () => {
    const set = adminWallets({ ADMIN_WALLETS: " a ,, b,\n c ," });
    expect([...set].sort()).toEqual(["a", "b", "c"]);
    expect(adminWallets({ ADMIN_WALLETS: undefined }).size).toBe(0);
    expect(adminWallets({ ADMIN_WALLETS: "" }).size).toBe(0);
  });
});

describe("actions are atomic and idempotent", () => {
  it("two parallel mutes make one active sanction; warnings stack", async () => {
    const mod = await staff();
    const target = await player();
    const input = {
      actor: mod.wallet,
      wallet: target.wallet,
      scope: "global",
      kind: "mute" as const,
      reason: "spam" as const,
      duration: "1h" as const,
    };
    const [a, b] = await Promise.all([issueSanction(env, input), issueSanction(env, input)]);
    expect(a.sanctionId).toBe(b.sanctionId);
    expect([a.created, b.created].filter(Boolean)).toHaveLength(1);
    const n = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM sanctions WHERE wallet = ?1 AND kind = 'mute'",
    )
      .bind(target.wallet)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
    const logs = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM mod_log WHERE target_wallet = ?1 AND action = 'mute'",
    )
      .bind(target.wallet)
      .first<{ n: number }>();
    expect(logs?.n).toBe(1);
    await issueSanction(env, { ...input, kind: "warn" });
    await issueSanction(env, { ...input, kind: "warn" });
    const warns = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM sanctions WHERE wallet = ?1 AND kind = 'warn'",
    )
      .bind(target.wallet)
      .first<{ n: number }>();
    expect(warns?.n).toBe(2);
  });

  it("removing the same thing twice removes once", async () => {
    const mod = await staff();
    const id = addPost((await player()).wallet);
    const input = { actor: mod.wallet, kind: "post" as const, id, reason: "spam" as const };
    const [a, b] = await Promise.all([removeContent(env, input), removeContent(env, input)]);
    expect(a.sanctionId).toBe(b.sanctionId);
    const again = await removeContent(env, input);
    expect(again.created).toBe(false);
    const n = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM sanctions WHERE target_id = ?1 AND kind = 'remove'",
    )
      .bind(id)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });
});

describe("what players see of their own actions", () => {
  it("/me/safety and the data export never show the moderator or the internal note", async () => {
    const mod = await staff();
    const second = await staff();
    const target = await player();
    const id = addPost(target.wallet, "bad words");
    const removed = await post("/api/v1/admin/moderation/remove", mod.cookie, {
      targetKind: "post",
      targetId: id,
      reason: "harassment",
      note: "INTERNAL-NOTE-XYZ",
    });
    expect(removed.status).toBe(200);
    const { sanctionId } = (await removed.json()) as { sanctionId: number };
    const appeal = await post("/api/v1/appeals", target.cookie, {
      sanctionId,
      text: "that was a joke",
    });
    expect(appeal.status).toBe(201);
    const { id: appealId } = (await appeal.json()) as { id: number };
    expect(
      (
        await post(`/api/v1/admin/moderation/appeals/${appealId}/decide`, second.cookie, {
          outcome: "upheld",
          note: "SECOND-NOTE-ABC",
        })
      ).status,
    ).toBe(200);

    const mine = await (await api("/api/v1/me/safety", { cookie: target.cookie })).text();
    for (const secret of [mod.wallet, second.wallet, "INTERNAL-NOTE-XYZ", "SECOND-NOTE-ABC"]) {
      expect(mine).not.toContain(secret);
    }
    expect(mine).toContain("harassment");
    expect(mine).toContain("that was a joke");

    let all = "";
    let cursor: string | null = null;
    for (let i = 0; i < 20; i++) {
      const url: string = `/api/v1/me/data-export${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res = await api(url, { cookie: target.cookie });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { next: string | null };
      all += JSON.stringify(body);
      cursor = body.next;
      if (!cursor) break;
    }
    for (const secret of [mod.wallet, second.wallet, "INTERNAL-NOTE-XYZ", "SECOND-NOTE-ABC"]) {
      expect(all).not.toContain(secret);
    }
    expect(all).toContain("harassment");
  });
});

describe("appeals", () => {
  it("can't be filed after 30 days", async () => {
    const mod = await staff();
    const target = await player();
    const id = addPost(target.wallet);
    const { sanctionId } = (await (
      await post("/api/v1/admin/moderation/remove", mod.cookie, {
        targetKind: "post",
        targetId: id,
        reason: "spam",
      })
    ).json()) as { sanctionId: number };
    await env.DB.prepare("UPDATE sanctions SET created_at = created_at - ?2 WHERE id = ?1")
      .bind(sanctionId, 31 * 86_400)
      .run();
    const res = await post("/api/v1/appeals", target.cookie, { sanctionId, text: "too late?" });
    expect(res.status).toBe(409);
  });

  it("a failed reversal leaves the appeal open so it can be decided again", async () => {
    const mod = await staff();
    const second = await staff();
    const target = await player();
    const id = addPost(target.wallet);
    const { sanctionId } = (await (
      await post("/api/v1/admin/moderation/remove", mod.cookie, {
        targetKind: "post",
        targetId: id,
        reason: "spam",
      })
    ).json()) as { sanctionId: number };
    const { id: appealId } = (await (
      await post("/api/v1/appeals", target.cookie, { sanctionId, text: "please" })
    ).json()) as { id: number };
    // The adapter fails to restore: the decision errors and the appeal stays open.
    registerContentAdapter("post", {
      describe: async (_e, i) => posts.get(i) ?? null,
      remove: async () => {},
      restore: async () => {
        throw new Error("adapter down");
      },
    });
    const failed = await post(
      `/api/v1/admin/moderation/appeals/${appealId}/decide`,
      second.cookie,
      { outcome: "reversed" },
    );
    expect(failed.status).toBeGreaterThanOrEqual(500);
    const still = await env.DB.prepare(
      "SELECT status, reviewed_by AS by FROM appeals WHERE id = ?1",
    )
      .bind(appealId)
      .first<{ status: string; by: string | null }>();
    expect(still).toEqual({ status: "open", by: null });
    // Adapter back: the same appeal can now be reversed.
    registerContentAdapter("post", {
      describe: async (_e, i) => posts.get(i) ?? null,
      remove: async () => {},
      restore: async () => {},
    });
    const ok = await post(`/api/v1/admin/moderation/appeals/${appealId}/decide`, second.cookie, {
      outcome: "reversed",
    });
    expect(ok.status).toBe(200);
  });
});

describe("export cursors", () => {
  it("rejects hand-made cursors with 400 and counts every page", async () => {
    const a = await player();
    const bad = [
      "%%%",
      btoa("null"),
      btoa("[]"),
      btoa('{"source":5,"cursor":null}'),
      btoa('{"source":"nope","cursor":null}'),
      btoa('{"source":"reports_filed","cursor":7}'),
      encodeCursor({ source: "reports_filed", cursor: "NaN" }),
      encodeCursor({ source: "reports_filed", cursor: "x".repeat(200) }),
    ];
    for (const cursor of bad) {
      const res = await api(`/api/v1/me/data-export?cursor=${encodeURIComponent(cursor)}`, {
        cookie: a.cookie,
      });
      expect(res.status, cursor).toBe(400);
    }
    // A well-formed cursor skips the "start" limit but still draws on the daily page budget.
    const good = encodeCursor({ source: "reports_filed", cursor: "0" });
    const res = await api(`/api/v1/me/data-export?cursor=${encodeURIComponent(good)}`, {
      cookie: a.cookie,
    });
    expect(res.status).toBe(200);
  });
});

describe("retention logs what it closes", () => {
  it("writes a mod_log row for held items nobody reviewed", async () => {
    const now = Math.floor(Date.now() / 1000);
    const id = `held-${crypto.randomUUID()}`;
    await env.DB.prepare(
      `INSERT INTO report_targets (target_kind, target_id, scope, author, status, open_reports, weight, held, first_at, last_at)
       VALUES ('post', ?1, 'public', ?2, 'open', 5, 5, 1, ?3, ?3)`,
    )
      .bind(id, randomAddress(), now - 15 * 86_400)
      .run();
    registerContentAdapter("post", {
      describe: async () => null,
      remove: async () => {},
      restore: async () => {},
      prune: async () => 0,
    });
    const out = await runRetention(env, now);
    expect(out.heldClosed).toBeGreaterThanOrEqual(1);
    const row = await env.DB.prepare("SELECT actor, action FROM mod_log WHERE target_id = ?1")
      .bind(id)
      .first<{ actor: string; action: string }>();
    expect(row).toEqual({ actor: "retention", action: "held_expired" });
    const again = await env.DB.prepare("SELECT COUNT(*) AS n FROM mod_log WHERE target_id = ?1")
      .bind(id)
      .first<{ n: number }>();
    expect(again?.n).toBe(1);
  });
});

describe("opaque refs", () => {
  const HEX = (b: ArrayBuffer) =>
    [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

  it("differ per scope, per wallet, and can't be matched by hashing the wallet", async () => {
    const w = randomAddress();
    const a = await refOf(env, "group:a", w);
    const b = await refOf(env, "group:b", w);
    expect(a).not.toBe(b);
    expect(a).toBe(await refOf(env, "group:a", w));
    expect(a).not.toBe(await refOf(env, "group:a", randomAddress()));
    for (const plain of [w, `safecrack-ref:${w}`, `group:a\n${w}`]) {
      const sha = HEX(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(plain)));
      expect(sha.startsWith(a.replace("user-", ""))).toBe(false);
    }
  });

  it("show the same person differently in two communities' queues", async () => {
    const owner = await player();
    registerScopePolicy("group", {
      canRead: async () => true,
      canPost: async () => ({ ok: true }),
      canModerate: async (_e, w) => w === owner.wallet,
      roleOf: async (_e, w) => (w === owner.wallet ? "owner" : null),
    });
    try {
      const author = await player();
      const one = addPost(author.wallet, "x", { kind: "group", id: "gA" });
      const two = addPost(author.wallet, "y", { kind: "group", id: "gB" });
      await report((await player()).cookie, one);
      await report((await player()).cookie, two);
      const authorOf = async (scope: string) => {
        const res = await api(`/api/v1/admin/moderation/queue?scope=${scope}`, {
          cookie: owner.cookie,
        });
        return ((await res.json()) as { items: { author: string }[] }).items[0]?.author;
      };
      const [x, y] = [await authorOf("group:gA"), await authorOf("group:gB")];
      expect(x).toMatch(/^user-/);
      expect(y).toMatch(/^user-/);
      expect(x).not.toBe(y);
    } finally {
      unregister("group", "policy");
    }
  });

  it("fail closed without the secret, and leave system actors alone", async () => {
    const noSecret = { ...env, NONCE_SECRET: undefined } as unknown as typeof env;
    await expect(refOf(noSecret, "group:a", randomAddress())).rejects.toThrow();
    const viewer = await player();
    await expect(
      forStaff(noSecret, viewer.wallet, { items: [{ author: randomAddress(), scope: "group:a" }] }),
    ).rejects.toThrow();
    const out = await forStaff(env, viewer.wallet, {
      items: [
        { actor: "system", targetWallet: "retention", scope: "group:a" },
        { actor: randomAddress(), scope: "group:a" },
      ],
    });
    expect(out.items[0]).toEqual({ actor: "system", targetWallet: "retention", scope: "group:a" });
    expect(out.items[1]?.actor).toMatch(/^user-/);
  });
});

describe("canReport", () => {
  it("a policy's canReport replaces canRead for reports", async () => {
    const author = await player();
    const member = await player();
    let allowed = true;
    registerScopePolicy("group", {
      canRead: async () => false,
      canReport: async (_e, w, _scope, targetId) => allowed && w === member.wallet && !!targetId,
      canPost: async () => ({ ok: true }),
      canModerate: async () => false,
      roleOf: async () => null,
    });
    try {
      const id = addPost(author.wallet, "dm text", GROUP);
      expect((await report(member.cookie, id)).status).toBe(201);
      const outsider = await player();
      expect((await report(outsider.cookie, id)).status).toBe(404);
      allowed = false;
      expect((await report((await player()).cookie, id)).status).toBe(404);
    } finally {
      unregister("group", "policy");
    }
  });
});

describe("sybil reports", () => {
  it("five brand-new wallets can't hold anyone's content, but their reports are kept", async () => {
    const author = await player();
    const id = addPost(author.wallet);
    for (let i = 0; i < 6; i++) {
      expect((await report((await player({ ageSecs: 30 })).cookie, id)).status).toBe(201);
    }
    expect(calls).toEqual([]);
    const row = await env.DB.prepare(
      "SELECT held, open_reports AS n, weight FROM report_targets WHERE target_id = ?1",
    )
      .bind(id)
      .first<{ held: number; n: number; weight: number }>();
    expect(row).toEqual({ held: 0, n: 6, weight: 0 });
    // Established reporters still do it; the new accounts add nothing to their weight.
    for (let i = 0; i < 5; i++) await report((await player()).cookie, id);
    expect(calls).toEqual([`hold:${id}`]);
  });

  it("a lost race refunds the reporter's daily count", async () => {
    const author = await player();
    const reporter = await player();
    const id = addPost(author.wallet);
    await Promise.all(Array.from({ length: 5 }, () => report(reporter.cookie, id)));
    // 1 report written; the 4 that lost the race cost nothing, so 9 more fit in the day.
    for (let i = 0; i < 9; i++) {
      expect((await report(reporter.cookie, addPost(author.wallet))).status).toBe(201);
    }
    expect((await report(reporter.cookie, addPost(author.wallet))).status).toBe(429);
  });
});

describe("staff probing", () => {
  it("a player with no role gets the same 404 for a real and a made-up thing", async () => {
    const author = await player();
    const nobody = await player();
    const real = addPost(author.wallet);
    const act = (targetId: string) =>
      post("/api/v1/admin/moderation/sanctions", nobody.cookie, {
        targetKind: "post",
        targetId,
        kind: "mute",
        reason: "spam",
        duration: "15m",
      });
    expect((await act(real)).status).toBe(404);
    expect((await act("missing")).status).toBe(404);
    await report((await player()).cookie, real);
    const resolve = (id: string) =>
      post(`/api/v1/admin/moderation/targets/post/${id}/resolve`, nobody.cookie, {
        status: "dismissed",
        reason: "no_violation",
      });
    expect((await resolve(real)).status).toBe(404);
    expect((await resolve("missing")).status).toBe(404);
  });
});

describe("removal cap under parallel requests", () => {
  it("lets only the removals under the cap through and puts the rest back", async () => {
    const mod = await staff();
    const now = Math.floor(Date.now() / 1000);
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < 19; i++) {
      stmts.push(
        env.DB.prepare(
          "INSERT INTO mod_log (actor, action, target_kind, target_id, scope, reason, created_at) VALUES (?1, 'remove', 'post', ?2, 'public', 'spam', ?3)",
        ).bind(mod.wallet, `old-${i}-${crypto.randomUUID()}`, now),
      );
    }
    await env.DB.batch(stmts);
    const author = await player();
    const ids = [addPost(author.wallet), addPost(author.wallet), addPost(author.wallet)];
    const results = await Promise.all(
      ids.map((id) =>
        post("/api/v1/admin/moderation/remove", mod.cookie, {
          targetKind: "post",
          targetId: id,
          reason: "spam",
        }),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const removed = ids.filter((id) => posts.get(id)?.removed);
    expect(removed).toHaveLength(1);
    const n = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM sanctions WHERE kind = 'remove' AND target_id IN (?1, ?2, ?3)`,
    )
      .bind(...ids)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });
});

describe("appeal decision failures", () => {
  it("a failure on the last step releases the claim, and a retry finishes", async () => {
    const mod = await staff();
    const second = await staff();
    const target = await player();
    const id = addPost(target.wallet);
    const { sanctionId } = (await (
      await post("/api/v1/admin/moderation/remove", mod.cookie, {
        targetKind: "post",
        targetId: id,
        reason: "spam",
      })
    ).json()) as { sanctionId: number };
    const { id: appealId } = (await (
      await post("/api/v1/appeals", target.cookie, { sanctionId, text: "please" })
    ).json()) as { id: number };
    const flaky = {
      ...env,
      DB: {
        prepare: (sql: string) =>
          sql.startsWith("UPDATE appeals SET status")
            ? { bind: () => ({ run: async () => Promise.reject(new Error("d1 hiccup")) }) }
            : env.DB.prepare(sql),
        batch: env.DB.batch.bind(env.DB),
      },
    } as unknown as typeof env;
    await expect(decideAppeal(flaky, second.wallet, appealId, "reversed")).rejects.toThrow();
    const mid = await env.DB.prepare("SELECT status, reviewed_by AS by FROM appeals WHERE id = ?1")
      .bind(appealId)
      .first<{ status: string; by: string | null }>();
    expect(mid).toEqual({ status: "open", by: null });
    await decideAppeal(env, second.wallet, appealId, "reversed");
    const end = await env.DB.prepare("SELECT status FROM appeals WHERE id = ?1")
      .bind(appealId)
      .first<{ status: string }>();
    expect(end?.status).toBe("reversed");
  });
});

describe("retention closes reports of expired held items", () => {
  it("closes the reports (credited), so the reporters can report again", async () => {
    const author = await player();
    const reporter = await player();
    const id = addPost(author.wallet);
    expect((await report(reporter.cookie, id)).status).toBe(201);
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("UPDATE report_targets SET held = 1, first_at = ?2 WHERE target_id = ?1")
      .bind(id, now - 15 * 86_400)
      .run();
    registerContentAdapter("post", {
      describe: async (_e, i) => posts.get(i) ?? null,
      remove: async () => {},
      restore: async () => {},
      prune: async () => 0,
    });
    await runRetention(env, now);
    const r = await env.DB.prepare(
      "SELECT status, handled_by AS by FROM reports WHERE target_id = ?1",
    )
      .bind(id)
      .first<{ status: string; by: string }>();
    expect(r).toEqual({ status: "actioned", by: "retention" });
    const stats = await env.DB.prepare("SELECT actioned FROM reporter_stats WHERE wallet = ?1")
      .bind(reporter.wallet)
      .first<{ actioned: number }>();
    expect(stats?.actioned).toBe(1);
    // The unique index no longer blocks them.
    expect((await report(reporter.cookie, id)).status).toBe(201);
  });
});

describe("report budget", () => {
  it("new accounts running out of budget doesn't lock out established players", async () => {
    const author = await player();
    // Earlier tests in the file may have spent some already: spend until it is empty.
    for (let i = 0; i < 500; i++) {
      try {
        await spendBudget(env, "reports-new", 500);
      } catch {
        break;
      }
    }
    const fresh = await player({ ageSecs: 30 });
    expect((await report(fresh.cookie, addPost(author.wallet))).status).toBe(503);
    expect((await report((await player()).cookie, addPost(author.wallet))).status).toBe(201);
  }, 60_000);
});
