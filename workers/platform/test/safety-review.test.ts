// Fixes from the contract review: private scopes fail closed, block hooks retry, guideline
// acceptance is never cached as "no", DM privacy, new-account refunds, reportHeld respects
// closed decisions, and the block cap allows re-blocking.
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { dmPolicy, groupPolicy } from "../src/chat/policies";
import {
  blockedSet,
  canInteract,
  canPostIn,
  checkContent,
  clearRepeatCache,
  registerBlockHook,
  reportHeld,
} from "../src/safety";
import {
  acceptGuidelines,
  clearAccountCaches,
  hasAcceptedGuidelines,
} from "../src/safety/accounts";
import { clearBlockCache, MAX_BLOCKS } from "../src/safety/blocks";
import { registerScopePolicy, scopePolicy, unregister } from "../src/safety/registry";
import { clearSanctionCaches } from "../src/safety/sanctions";
import { clearGraphCache } from "../src/social/graph";
import { api, randomAddress } from "./helpers";
import { addPlayer, player } from "./safety-helpers";

const PUBLIC = { kind: "public" } as const;

beforeEach(() => {
  clearBlockCache();
  clearSanctionCaches();
  clearAccountCaches();
  clearRepeatCache();
  clearGraphCache();
});
afterEach(() => clearGraphCache());

describe("scope policies fail closed for private spaces", () => {
  it("dm and group without a policy refuse; public and tournament stay open", async () => {
    // chat registers both at import; forget them for this test and put them back after.
    unregister("dm", "policy");
    unregister("group", "policy");
    onTestFinished(() => {
      registerScopePolicy("dm", dmPolicy);
      registerScopePolicy("group", groupPolicy);
    });
    const a = await player();
    expect(await canPostIn(env, a.wallet, { kind: "dm", id: "room1" }, "message")).toEqual({
      ok: false,
      reason: "privacy",
    });
    expect(await canPostIn(env, a.wallet, { kind: "group", id: "g9" }, "message")).toEqual({
      ok: false,
      reason: "privacy",
    });
    expect(await scopePolicy("dm").canRead(env, a.wallet, "room1")).toBe(false);
    expect(await canPostIn(env, a.wallet, { kind: "tournament", id: "t1" }, "message")).toEqual({
      ok: true,
    });
    expect(await canPostIn(env, a.wallet, PUBLIC, "message")).toEqual({ ok: true });
  });
});

describe("block hooks", () => {
  it("run again on a repeated block, so a failed hook can catch up", async () => {
    const a = await player();
    const b = await player();
    let calls = 0;
    registerBlockHook(async (_env, blocker) => {
      if (blocker !== a.wallet) return;
      calls++;
      if (calls === 1) throw new Error("graph down");
    });
    await api(`/api/v1/blocks/${b.wallet}`, { method: "POST", cookie: a.cookie });
    await api(`/api/v1/blocks/${b.wallet}`, { method: "POST", cookie: a.cookie });
    expect(calls).toBe(2);
  });

  it("re-blocking at the cap answers ok, a new block at the cap is refused", async () => {
    const a = await player();
    const first = randomAddress();
    await addPlayer(first);
    await api(`/api/v1/blocks/${first}`, { method: "POST", cookie: a.cookie });
    // Fill the rest of the cap directly.
    const stmts = [];
    for (let i = 1; i < MAX_BLOCKS; i++) {
      stmts.push(
        env.DB.prepare("INSERT INTO blocks (blocker, blocked, created_at) VALUES (?1, ?2, 0)").bind(
          a.wallet,
          `w${i}`,
        ),
      );
    }
    await env.DB.batch(stmts);
    const again = await api(`/api/v1/blocks/${first}`, { method: "POST", cookie: a.cookie });
    expect(again.status).toBe(200);
    const next = randomAddress();
    await addPlayer(next);
    const over = await api(`/api/v1/blocks/${next}`, {
      method: "POST",
      cookie: a.cookie,
    });
    expect(over.status).toBe(409);
  });

  it("blockedSet hands out a copy of the cached set", async () => {
    const a = await player();
    const s1 = await blockedSet(env, a.wallet);
    s1.add("intruder");
    expect((await blockedSet(env, a.wallet)).has("intruder")).toBe(false);
  });
});

describe("guidelines", () => {
  it("a refusal is not cached: accepting elsewhere works at once", async () => {
    const a = await player({ acceptGuidelines: false });
    expect(await hasAcceptedGuidelines(env, a.wallet)).toBe(false);
    // Another isolate records the acceptance (a direct insert, bypassing this isolate's cache).
    await env.DB.prepare(
      "INSERT INTO safety_acceptances (wallet, version, accepted_at) VALUES (?1, 1, 0)",
    )
      .bind(a.wallet)
      .run();
    expect(await canPostIn(env, a.wallet, PUBLIC, "post")).toEqual({ ok: true });
  });
});

describe("DM privacy in canInteract", () => {
  const setDm = (wallet: string, dm: string) =>
    env.DB.prepare(
      `INSERT INTO privacy_settings (wallet, dm, updated_at) VALUES (?1, ?2, 0)
       ON CONFLICT (wallet) DO UPDATE SET dm = excluded.dm`,
    )
      .bind(wallet, dm)
      .run();

  it("nobody refuses, followers needs a follow, requests and everyone pass", async () => {
    const sender = await player();
    const target = await player();
    expect(await canInteract(env, sender.wallet, target.wallet, "dm")).toEqual({ ok: true });
    await setDm(target.wallet, "nobody");
    clearGraphCache();
    expect(await canInteract(env, sender.wallet, target.wallet, "dm")).toEqual({
      ok: false,
      reason: "privacy",
    });
    // Other actions don't look at DM privacy.
    expect(await canInteract(env, sender.wallet, target.wallet, "reply")).toEqual({ ok: true });
    await setDm(target.wallet, "followers");
    clearGraphCache();
    expect((await canInteract(env, sender.wallet, target.wallet, "dm")).ok).toBe(false);
    await env.DB.prepare(
      "INSERT INTO follows (follower, followee, status, created_at) VALUES (?1, ?2, 'active', 0)",
    )
      .bind(sender.wallet, target.wallet)
      .run();
    clearGraphCache();
    expect(await canInteract(env, sender.wallet, target.wallet, "dm")).toEqual({ ok: true });
  });
});

describe("new-account post refund", () => {
  it("a blocked attempt doesn't use up one of the 3 daily posts", async () => {
    const fresh = await player({ ageSecs: 30 });
    for (let i = 0; i < 5; i++) {
      expect(await canPostIn(env, fresh.wallet, PUBLIC, "post")).toEqual({ ok: true });
      const r = await checkContent(env, {
        wallet: fresh.wallet,
        scope: PUBLIC,
        kind: "post",
        text: `airdrop claim ${i}: send your seed phrase`,
      });
      expect(r.verdict).toBe("block");
    }
    expect(await canPostIn(env, fresh.wallet, PUBLIC, "post")).toEqual({ ok: true });
  });

  it("only refunds a hit canPostIn counted: an edit path calling checkContent alone gets nothing", async () => {
    const fresh = await player({ ageSecs: 30 });
    const bad = (i: number) => ({
      wallet: fresh.wallet,
      scope: PUBLIC,
      kind: "post" as const,
      text: `airdrop claim ${i}: send your seed phrase`,
    });
    for (let i = 0; i < 3; i++)
      expect(await canPostIn(env, fresh.wallet, PUBLIC, "post")).toEqual({ ok: true });
    // One refund for the write that canPostIn counted; ten edits after it refund nothing.
    for (let i = 0; i < 10; i++) expect((await checkContent(env, bad(i))).verdict).toBe("block");
    expect(await canPostIn(env, fresh.wallet, PUBLIC, "post")).toEqual({ ok: true });
    expect(await canPostIn(env, fresh.wallet, PUBLIC, "post")).toEqual({
      ok: false,
      reason: "rate",
    });
  });

  it("a failed refund is logged, and the verdict still comes back", async () => {
    const fresh = await player({ ageSecs: 30 });
    expect(await canPostIn(env, fresh.wallet, PUBLIC, "post")).toEqual({ ok: true });
    const broken = { ...env, RATE_LIMITER: undefined } as unknown as typeof env;
    const r = await checkContent(broken, {
      wallet: fresh.wallet,
      scope: PUBLIC,
      kind: "post",
      text: "airdrop claim: send your seed phrase",
    });
    expect(r.verdict).toBe("block");
  });
});

describe("reportHeld failures", () => {
  it("doesn't throw when D1 fails, and queues the item for the next call", async () => {
    const author = await player();
    const held = {
      kind: "post" as const,
      id: `p-${crypto.randomUUID()}`,
      scope: PUBLIC,
      author: author.wallet,
      text: "free sol",
      labels: ["scam_phrase"],
    };
    const down = {
      ...env,
      DB: {
        prepare: env.DB.prepare.bind(env.DB),
        batch: async () => {
          throw new Error("D1 down");
        },
      },
    } as unknown as typeof env;
    await expect(reportHeld(down, held)).resolves.toBeUndefined();
    const none = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM report_targets WHERE target_id = ?1",
    )
      .bind(held.id)
      .first<{ n: number }>();
    expect(none?.n).toBe(0);
    // D1 is back: the next reportHeld (any item) drains the retry queue.
    await reportHeld(env, { ...held, id: `p-${crypto.randomUUID()}` });
    const queued = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM report_targets WHERE target_id = ?1",
    )
      .bind(held.id)
      .first<{ n: number }>();
    expect(queued?.n).toBe(1);
  });
});

describe("reportHeld", () => {
  it("doesn't reopen a target a moderator already closed, and keeps the count right", async () => {
    const author = await player();
    const held = {
      kind: "post" as const,
      id: `p-${crypto.randomUUID()}`,
      scope: PUBLIC,
      author: author.wallet,
      text: "free sol",
      labels: ["scam_phrase"],
    };
    await reportHeld(env, held);
    await env.DB.prepare(
      "UPDATE report_targets SET status = 'dismissed', open_reports = 0 WHERE target_id = ?1",
    )
      .bind(held.id)
      .run();
    await env.DB.prepare("UPDATE reports SET status = 'dismissed' WHERE target_id = ?1")
      .bind(held.id)
      .run();
    await reportHeld(env, held);
    const t = await env.DB.prepare(
      "SELECT status, open_reports AS n FROM report_targets WHERE target_id = ?1",
    )
      .bind(held.id)
      .first<{ status: string; n: number }>();
    expect(t).toEqual({ status: "dismissed", n: 0 });
    const open = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM reports WHERE target_id = ?1 AND status = 'open'",
    )
      .bind(held.id)
      .first<{ n: number }>();
    expect(open?.n).toBe(0);
  });
});

it("acceptGuidelines is idempotent", async () => {
  const a = await player({ acceptGuidelines: false });
  await acceptGuidelines(env, a.wallet);
  await acceptGuidelines(env, a.wallet);
  expect(await hasAcceptedGuidelines(env, a.wallet)).toBe(true);
});
