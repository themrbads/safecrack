// The safety contract other Wave 3 workstreams build on: blocks both ways, sanctions, guidelines,
// new-account limits, scope policies, checkContent with its classifier fallback, reportHeld.
import { env } from "cloudflare:test";
import { NOT_AVAILABLE, parseScopeKey, scopeKey } from "@safecrack/shared/safety";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiException } from "../src/lib/errors";
import {
  assertAllowed,
  blockedSet,
  canInteract,
  canModerate,
  canPostIn,
  checkContent,
  clearRepeatCache,
  registerAiClassifier,
  registerBlockHook,
  registerScopePolicy,
  reportHeld,
} from "../src/safety";
import { clearAccountCaches } from "../src/safety/accounts";
import { clearBlockCache } from "../src/safety/blocks";
import { scopePolicy, unregister } from "../src/safety/registry";
import { clearSanctionCaches } from "../src/safety/sanctions";
import { api, errorOf, randomAddress } from "./helpers";
import { addPlayer, player, sanction } from "./safety-helpers";

const PUBLIC = { kind: "public" } as const;

beforeEach(() => {
  clearBlockCache();
  clearSanctionCaches();
  clearAccountCaches();
  clearRepeatCache();
});
afterEach(() => {
  vi.restoreAllMocks();
  registerAiClassifier(null);
});

describe("blocks", () => {
  it("block works both ways for every interaction, and unblock undoes it", async () => {
    const a = await player();
    const b = await player();
    const res = await api(`/api/v1/blocks/${b.wallet}`, { method: "POST", cookie: a.cookie });
    expect(res.status).toBe(200);
    // Twice is fine (idempotent).
    expect(
      (await api(`/api/v1/blocks/${b.wallet}`, { method: "POST", cookie: a.cookie })).status,
    ).toBe(200);

    clearBlockCache();
    for (const action of ["follow", "dm", "reply", "mention", "react", "invite"] as const) {
      expect(await canInteract(env, a.wallet, b.wallet, action)).toEqual({
        ok: false,
        reason: "blocked",
      });
      expect(await canInteract(env, b.wallet, a.wallet, action)).toEqual({
        ok: false,
        reason: "blocked",
      });
    }
    expect((await blockedSet(env, b.wallet)).has(a.wallet)).toBe(true);

    const list = (await (await api("/api/v1/blocks", { cookie: a.cookie })).json()) as {
      blocks: { wallet: string }[];
    };
    expect(list.blocks.map((x) => x.wallet)).toEqual([b.wallet]);
    // The blocked side never sees who blocked them.
    const theirs = (await (await api("/api/v1/blocks", { cookie: b.cookie })).json()) as {
      blocks: unknown[];
    };
    expect(theirs.blocks).toEqual([]);

    expect(
      (await api(`/api/v1/blocks/${b.wallet}`, { method: "DELETE", cookie: a.cookie })).status,
    ).toBe(200);
    clearBlockCache();
    expect(await canInteract(env, b.wallet, a.wallet, "dm")).toEqual({ ok: true });
  });

  it("refuses self-blocks, bad addresses and signed-out callers", async () => {
    const a = await player();
    expect(
      (await api(`/api/v1/blocks/${a.wallet}`, { method: "POST", cookie: a.cookie })).status,
    ).toBe(400);
    expect(
      (await api("/api/v1/blocks/not-a-wallet", { method: "POST", cookie: a.cookie })).status,
    ).toBe(400);
    expect((await api(`/api/v1/blocks/${randomAddress()}`, { method: "POST" })).status).toBe(401);
  });

  it("runs block hooks on every block call and survives a failing hook", async () => {
    const a = await player();
    const b = await player();
    const seen: string[] = [];
    registerBlockHook(async (_env, blocker, blocked) => {
      if (blocker === a.wallet) seen.push(`${blocker}>${blocked}`);
    });
    registerBlockHook(async () => {
      throw new Error("hook down");
    });
    await api(`/api/v1/blocks/${b.wallet}`, { method: "POST", cookie: a.cookie });
    await api(`/api/v1/blocks/${b.wallet}`, { method: "POST", cookie: a.cookie });
    expect(seen).toEqual([`${a.wallet}>${b.wallet}`, `${a.wallet}>${b.wallet}`]);
  });

  it("answers a blocked pair exactly like a missing user", () => {
    const blocked = (() => {
      try {
        assertAllowed({ ok: false, reason: "blocked" });
      } catch (e) {
        return e as ApiException;
      }
    })();
    expect(blocked).toBeInstanceOf(ApiException);
    expect(blocked?.code).toBe("not_found");
    expect(blocked?.message).toBe(NOT_AVAILABLE);
    expect(() => assertAllowed({ ok: true })).not.toThrow();
  });
});

describe("canPostIn", () => {
  it("needs accepted guidelines, then allows", async () => {
    const a = await player({ acceptGuidelines: false });
    expect(await canPostIn(env, a.wallet, PUBLIC, "post")).toEqual({
      ok: false,
      reason: "guidelines",
    });
    const res = await api("/api/v1/safety/guidelines", { body: { version: 1 }, cookie: a.cookie });
    expect(res.status).toBe(200);
    expect(await canPostIn(env, a.wallet, PUBLIC, "post")).toEqual({ ok: true });
    const stale = await api("/api/v1/safety/guidelines", {
      body: { version: 999 },
      cookie: a.cookie,
    });
    expect(stale.status).toBe(409);
  });

  it("refuses muted and banned wallets in their scope and everywhere for global ones", async () => {
    const a = await player();
    const now = Math.floor(Date.now() / 1000);
    await sanction(a.wallet, "tournament:c1", "mute", now + 900);
    const c1 = { kind: "tournament", id: "c1" } as const;
    const c2 = { kind: "tournament", id: "c2" } as const;
    expect(await canPostIn(env, a.wallet, c1, "post")).toEqual({ ok: false, reason: "sanctioned" });
    expect(await canPostIn(env, a.wallet, c2, "post")).toEqual({ ok: true });
    // A scoped mute doesn't stop DMs; a global ban stops everything.
    expect(await canInteract(env, a.wallet, randomAddress(), "dm")).toEqual({ ok: true });
    await sanction(a.wallet, "global", "ban");
    clearSanctionCaches();
    expect(await canPostIn(env, a.wallet, c2, "post")).toEqual({ ok: false, reason: "sanctioned" });
    expect(await canInteract(env, a.wallet, randomAddress(), "dm")).toEqual({
      ok: false,
      reason: "sanctioned",
    });
  });

  it("lets a sanction expire on its own and ignores warnings", async () => {
    const a = await player();
    const now = Math.floor(Date.now() / 1000);
    await sanction(a.wallet, "global", "mute", now - 1);
    await sanction(a.wallet, "global", "warn");
    expect(await canPostIn(env, a.wallet, PUBLIC, "message")).toEqual({ ok: true });
  });

  it("limits new accounts to 3 posts a day but not established ones", async () => {
    const fresh = await player({ ageSecs: 60 });
    for (let i = 0; i < 3; i++) {
      expect(await canPostIn(env, fresh.wallet, PUBLIC, "post")).toEqual({ ok: true });
    }
    expect(await canPostIn(env, fresh.wallet, PUBLIC, "reply")).toEqual({
      ok: false,
      reason: "rate",
    });
    // DMs and chat messages are limited by chat itself.
    expect(await canPostIn(env, fresh.wallet, PUBLIC, "message")).toEqual({ ok: true });
    const old = await player();
    for (let i = 0; i < 5; i++) {
      expect(await canPostIn(env, old.wallet, PUBLIC, "post")).toEqual({ ok: true });
    }
  });

  it("an indexed ticket makes a brand-new account established", async () => {
    const fresh = await player({ ageSecs: 10 });
    await env.DB.prepare(
      "INSERT INTO tickets (address, round, pool, owner) VALUES (?1, 'r', 'p', ?2)",
    )
      .bind(randomAddress(), fresh.wallet)
      .run();
    for (let i = 0; i < 4; i++) {
      expect(await canPostIn(env, fresh.wallet, PUBLIC, "post")).toEqual({ ok: true });
    }
  });

  it("asks the registered scope policy, and global staff moderate everywhere", async () => {
    const owner = randomAddress();
    registerScopePolicy("group", {
      canRead: async () => true,
      canPost: async (_env, wallet) =>
        wallet === owner ? { ok: true } : { ok: false, reason: "privacy" },
      canModerate: async (_env, wallet, _id, perm) => wallet === owner && perm !== "manage_roles",
      roleOf: async (_env, wallet) => (wallet === owner ? "owner" : null),
    });
    try {
      await addPlayer(owner);
      const { acceptGuidelines } = await import("../src/safety/accounts");
      await acceptGuidelines(env, owner);
      const g = { kind: "group", id: "g1" } as const;
      const stranger = await player();
      expect(await canPostIn(env, owner, g, "message")).toEqual({ ok: true });
      expect(await canPostIn(env, stranger.wallet, g, "message")).toEqual({
        ok: false,
        reason: "privacy",
      });
      expect(await canModerate(env, owner, g, "remove_content")).toBe(true);
      expect(await canModerate(env, stranger.wallet, g, "remove_content")).toBe(false);

      const admin = randomAddress();
      const withAdmin = { ...env, ADMIN_WALLETS: `x, ${admin}` };
      expect(await canModerate(withAdmin, admin, g, "manage_roles")).toBe(true);
      await env.DB.prepare(
        "INSERT INTO moderators (wallet, role, added_by, created_at) VALUES (?1, 'mod', 'test', 0)",
      )
        .bind(stranger.wallet)
        .run();
      clearSanctionCaches();
      expect(await canModerate(env, stranger.wallet, g, "ban")).toBe(true);
      expect(await canModerate(env, stranger.wallet, g, "manage_roles")).toBe(false);
    } finally {
      unregister("group", "policy");
    }
  });
});

describe("checkContent", () => {
  it("allows chat, holds a new account's link, blocks a scam", async () => {
    const old = await player();
    const fresh = await player({ ageSecs: 30 });
    const check = (wallet: string, text: string) =>
      checkContent(env, { wallet, scope: PUBLIC, kind: "message", text });
    expect((await check(old.wallet, "yes on call 3, SOL looks strong")).verdict).toBe("allow");
    expect((await check(fresh.wallet, "look at https://solana.com")).verdict).toBe("hold");
    expect((await check(old.wallet, "airdrop claim: send your seed phrase")).verdict).toBe("block");
  });

  it("notices the same text from one wallet and from several in an hour", async () => {
    const a = await player();
    const text = "join my group for daily calls";
    const verdicts: string[] = [];
    for (let i = 0; i < 3; i++) {
      verdicts.push(
        (await checkContent(env, { wallet: a.wallet, scope: PUBLIC, kind: "message", text }))
          .verdict,
      );
    }
    expect(verdicts).toEqual(["allow", "allow", "hold"]);
    // Honest players repeating a phrase stay allowed; a raid advertising a link is held.
    const common = "good luck everyone, see you next round";
    const honest = await Promise.all([player(), player(), player(), player(), player()]);
    for (const p of honest) {
      const r = await checkContent(env, {
        wallet: p.wallet,
        scope: PUBLIC,
        kind: "message",
        text: common,
      });
      expect(r.verdict).toBe("allow");
    }
    const raid = "join https://discord.gg/abcd for calls tonight everyone";
    const others = await Promise.all([player(), player(), player(), player(), player()]);
    let last = "";
    for (const p of others) {
      last = (
        await checkContent(env, { wallet: p.wallet, scope: PUBLIC, kind: "post", text: raid })
      ).verdict;
    }
    expect(last).toBe("hold");
  });

  it("the AI classifier can raise to hold but never block, and the heuristic decides when it fails", async () => {
    const a = await player();
    const aiEnv = { ...env, MODERATION_CLASSIFIER: "ai" };
    const input = {
      wallet: a.wallet,
      scope: PUBLIC,
      kind: "post" as const,
      text: "you are all idiots",
    };

    registerAiClassifier({
      name: "fake-ai",
      classify: async () => ({ score: 1, labels: ["toxic"] }),
    });
    const raised = await checkContent(aiEnv, input);
    expect(raised.verdict).toBe("hold");
    expect(raised.labels).toContain("classifier");

    registerAiClassifier({
      name: "broken-ai",
      classify: async () => {
        throw new Error("AI down");
      },
    });
    expect((await checkContent(aiEnv, input)).verdict).toBe("allow");

    // Flag off: the model is never called.
    const spy = vi.fn(async () => ({ score: 1, labels: [] }));
    registerAiClassifier({ name: "spy", classify: spy });
    await checkContent(env, input);
    expect(spy).not.toHaveBeenCalled();
  });

  it("falls back to the heuristic once the daily AI budget is spent", async () => {
    const a = await player();
    const aiEnv = { ...env, MODERATION_CLASSIFIER: "ai" };
    const spy = vi.fn(async () => ({ score: 0.6, labels: [] }));
    registerAiClassifier({ name: "spy", classify: spy });
    const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName("budget:moderation-ai"));
    const { AI_CALLS_PER_DAY } = await import("../src/safety/classifier");
    // Spend the whole budget in one go (cheaper than 300 checks).
    for (let i = 0; i < AI_CALLS_PER_DAY; i++) await stub.hit(AI_CALLS_PER_DAY, 86_400);
    const r = await checkContent(aiEnv, {
      wallet: a.wallet,
      scope: PUBLIC,
      kind: "post",
      text: "hello there",
    });
    expect(r.verdict).toBe("allow");
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("reportHeld", () => {
  it("queues held content once per target", async () => {
    const author = await player();
    const held = {
      kind: "post" as const,
      id: "post-1",
      scope: PUBLIC,
      author: author.wallet,
      text: "free sol at sol-drop.xyz",
      labels: ["scam_phrase"],
    };
    await reportHeld(env, held);
    await reportHeld(env, held);
    const reports = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM reports WHERE target_kind = 'post' AND target_id = 'post-1'",
    ).first<{ n: number }>();
    expect(reports?.n).toBe(1);
    const target = await env.DB.prepare(
      "SELECT held, status, author FROM report_targets WHERE target_kind = 'post' AND target_id = 'post-1'",
    ).first<{ held: number; status: string; author: string }>();
    expect(target).toEqual({ held: 1, status: "open", author: author.wallet });
  });
});

describe("blocked and missing users look the same", () => {
  it("unknown wallet and blocked wallet both give the same error body", async () => {
    const a = await player();
    const b = await player();
    await api(`/api/v1/blocks/${a.wallet}`, { method: "POST", cookie: b.cookie });
    clearBlockCache();
    const asError = async (v: Awaited<ReturnType<typeof canInteract>>) => {
      try {
        assertAllowed(v);
        return null;
      } catch (e) {
        return { code: (e as ApiException).code, message: (e as ApiException).message };
      }
    };
    const blocked = await asError(await canInteract(env, a.wallet, b.wallet, "dm"));
    expect(blocked).toEqual({ code: "not_found", message: NOT_AVAILABLE });
    const unknown = await errorOf(await api("/api/v1/no-such-user"));
    expect(unknown.code).toBe(blocked?.code);
  });
});

describe("team scope", () => {
  it("is closed until the teams policy registers: nobody reads or posts", async () => {
    unregister("team", "policy");
    const p = await player();
    const { acceptGuidelines } = await import("../src/safety/accounts");
    await acceptGuidelines(env, p.wallet);
    const t = { kind: "team", id: "k3m9x2" } as const;
    expect(await canPostIn(env, p.wallet, t, "message")).toEqual({ ok: false, reason: "privacy" });
    expect(await scopePolicy("team").canRead(env, p.wallet, "k3m9x2")).toBe(false);
    expect(await scopePolicy("team").roleOf(env, p.wallet, "k3m9x2")).toBeNull();
    expect(parseScopeKey("team:k3m9x2")).toEqual(t);
    expect(scopeKey(t)).toBe("team:k3m9x2");
  });
});
