// Profile routes: sign-in, handle rules, edits only by the owner, privacy, the feature flag, and
// profile cards, and stats / series / history served from the rollup's rows.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { applyTransactions } from "../src/indexer/apply";
import { decodeTransaction } from "../src/indexer/decode";
import worker from "../src/index";
import { PUBLIC_READS_PER_MINUTE } from "../src/routes/profiles";
import { clearCardCache, getProfileCards, PRIVACY_LAG_MS } from "../src/profiles/cards";
import { clearProfileCache, targetByHandle } from "../src/profiles/store";
import { getPlayerTotals } from "../src/profiles/totals";
import { localLimit, resetLocalLimits } from "../src/lib/rate-limit";
import { drain, STATS_TABLES } from "../src/profiles/rollup";
import { api, BASE, errorOf, newWallet, signText } from "./helpers";
import { resetDb, TXS } from "./indexer-helpers";

// biome-ignore lint/suspicious/noExplicitAny: response bodies in tests
type Json = any;

let ip = 0;
async function signIn(): Promise<{ wallet: string; cookie: string }> {
  const w = await newWallet();
  const n = (await (await api("/api/v1/auth/nonce", { body: { address: w.address } })).json()) as {
    message: string;
  };
  const res = await api("/api/v1/auth/verify", {
    body: { address: w.address, message: n.message, signature: await signText(w, n.message) },
    headers: { "cf-connecting-ip": `10.7.0.${++ip}` },
  });
  expect(res.status).toBe(200);
  return { wallet: w.address, cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "" };
}

const put = (cookie: string | undefined, body: unknown) =>
  api("/api/v1/profiles/me", { method: "PUT", body, cookie });
const get = (path: string, cookie?: string) => api(`/api/v1${path}`, { cookie });

async function withEnv(path: string, overrides: Record<string, string>) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(`${BASE}${path}`) as Parameters<typeof worker.fetch>[0],
    { ...env, ...overrides },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM profiles"),
    env.DB.prepare("DELETE FROM handle_history"),
    ...STATS_TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  ]);
  resetLocalLimits();
  clearProfileCache();
  clearCardCache();
});

describe("own profile", () => {
  it("rejects unsigned reads and edits with 401", async () => {
    expect((await get("/profiles/me")).status).toBe(401);
    const res = await put(undefined, { handle: "nobody_here" });
    expect(res.status).toBe(401);
    expect((await errorOf(res)).code).toBe("unauthorized");
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM profiles").first("n")).toBe(0);
  });

  it("is created on first use, then claims a handle that shows publicly", async () => {
    const a = await signIn();
    const me = (await (await get("/profiles/me", a.cookie)).json()) as Json;
    expect(me.profile).toMatchObject({
      handle: null,
      avatar: "ring-0",
      wallet: a.wallet,
      isOwner: true,
    });
    expect(me.sections).toMatchObject({ level: null, achievements: [], tournaments: [] });
    // Reading your own profile (and stats, series, history) never creates a row.
    for (const path of [
      "/profiles/me/stats",
      "/profiles/me/stats/series?metric=accuracy&period=week",
      "/profiles/me/history",
    ])
      expect((await get(path, a.cookie)).status).toBe(200);
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM profiles WHERE wallet = ?")
      .bind(a.wallet)
      .first<{ n: number }>();
    expect(rows?.n).toBe(0);

    const res = await put(a.cookie, {
      handle: "  Vault_Cracker ",
      displayName: "Vault Cracker",
      bio: "<b>hi</b>\u0000",
      avatar: "ring-4",
    });
    expect(res.status).toBe(200);
    const pub = (await (await get("/profiles/vault_cracker")).json()) as Json;
    expect(pub.profile).toMatchObject({
      handle: "vault_cracker",
      displayName: "Vault Cracker",
      bio: "<b>hi</b>", // stored as plain text; the app escapes it
      avatar: "ring-4",
      wallet: a.wallet,
      isOwner: false,
    });
    expect(pub.profile.settings).toBeUndefined();
    expect((await get("/profiles/VAULT_CRACKER")).status).toBe(200);
  });

  it("only ever edits the signed-in wallet's own profile", async () => {
    const a = await signIn();
    const b = await signIn();
    await put(a.cookie, { handle: "alice_a", bio: "mine" });
    await put(b.cookie, { bio: "not yours" });
    const alice = (await (await get("/profiles/alice_a")).json()) as Json;
    expect(alice.profile.bio).toBe("mine");
    // There is no route to edit someone else's profile.
    const res = await api("/api/v1/profiles/alice_a", {
      method: "PUT",
      body: { bio: "x" },
      cookie: b.cookie,
    });
    expect(res.status).toBe(404);
    // And the body can't name a wallet.
    expect((await put(b.cookie, { wallet: a.wallet, bio: "x" })).status).toBe(400);
  });
});

describe("handle rules", () => {
  it("refuses reserved, official-looking and wallet-like names", async () => {
    const a = await signIn();
    for (const [handle, problem] of [
      ["admin", "reserved"],
      ["safecrack_help", "looks_official"],
      ["4wfxwp5brkrcrd7m", "looks_like_wallet"],
      ["no", "too_short"],
    ]) {
      const res = await put(a.cookie, { handle });
      expect(res.status).toBe(400);
      expect(((await res.json()) as Json).error.details.problem).toBe(problem);
    }
  });

  it("one handle per wallet, unique, and changed at most once a week", async () => {
    const a = await signIn();
    const b = await signIn();
    expect((await put(a.cookie, { handle: "first_name" })).status).toBe(200);
    const taken = await put(b.cookie, { handle: "First_Name" });
    expect(taken.status).toBe(409);
    expect(((await taken.json()) as Json).error.details.problem).toBe("taken");
    // Same handle again is not a change.
    expect((await put(a.cookie, { handle: "first_name", bio: "x" })).status).toBe(200);
    const again = await put(a.cookie, { handle: "second_name" });
    expect(again.status).toBe(429);
    // A week later it may change, and the old handle is free.
    await env.DB.prepare(
      "UPDATE profiles SET handle_changed_at = handle_changed_at - 604800",
    ).run();
    expect((await put(a.cookie, { handle: "second_name" })).status).toBe(200);
    expect((await get("/profiles/first_name")).status).toBe(404);
  });
});

describe("impersonation", () => {
  it("refuses look-alike handles and display names that pose as staff or another player", async () => {
    const a = await signIn();
    const b = await signIn();
    for (const [handle, problem] of [
      ["safe_crack", "reserved"],
      ["s4fecrack_fan", "looks_official"],
      ["adm1n", "reserved"],
    ]) {
      const res = await put(a.cookie, { handle });
      expect(((await res.json()) as Json).error.details.problem).toBe(problem);
    }
    expect((await put(a.cookie, { handle: "heris" })).status).toBe(200);
    // her1s reads the same as heris, so it counts as taken.
    expect(
      ((await (await put(b.cookie, { handle: "her1s" })).json()) as Json).error.details.problem,
    ).toBe("taken");
    for (const [displayName, problem] of [
      ["Safecrack Support", "looks_official"],
      ["@heris", "at_sign"],
      ["Her1s", "looks_like_handle"],
      ["\u200b\u2066\ufeff", "empty"],
    ]) {
      const res = await put(b.cookie, { displayName });
      expect(res.status).toBe(400);
      expect(((await res.json()) as Json).error.details).toMatchObject({
        problem,
        field: "displayName",
      });
    }
    // Your own handle as a display name is fine.
    expect((await put(a.cookie, { displayName: "Heris" })).status).toBe(200);
  });

  it("holds a released handle for its previous owner for 30 days", async () => {
    const a = await signIn();
    const b = await signIn();
    await put(a.cookie, { handle: "old_name" });
    await env.DB.prepare(
      "UPDATE profiles SET handle_changed_at = handle_changed_at - 604800",
    ).run();
    expect((await put(a.cookie, { handle: "new_name" })).status).toBe(200);
    const taken = await put(b.cookie, { handle: "old_name" });
    expect(taken.status).toBe(409);
    expect(((await taken.json()) as Json).error.details.problem).toBe("recently_used");
    expect(
      ((await (await put(b.cookie, { displayName: "old name" })).json()) as Json).error.details
        .problem,
    ).toBe("looks_like_handle");
    // The previous owner can take it back (after the weekly limit).
    await env.DB.prepare(
      "UPDATE profiles SET handle_changed_at = handle_changed_at - 604800",
    ).run();
    expect((await put(a.cookie, { handle: "old_name" })).status).toBe(200);
    // After 30 days anyone can have a released handle.
    await env.DB.prepare(
      "UPDATE profiles SET handle_changed_at = handle_changed_at - 604800",
    ).run();
    expect((await put(a.cookie, { handle: "third_name" })).status).toBe(200);
    await env.DB.prepare("UPDATE handle_history SET released_at = released_at - 2592000").run();
    expect((await put(b.cookie, { handle: "old_name" })).status).toBe(200);
  });
});

describe("privacy", () => {
  it("a private profile is a 404 to others, everywhere, and visible to its owner", async () => {
    const a = await signIn();
    const other = await signIn();
    await put(a.cookie, { handle: "quiet_one", profileVisibility: "private" });
    for (const path of [
      "/profiles/quiet_one",
      "/profiles/quiet_one/stats",
      "/profiles/quiet_one/stats/series",
      "/profiles/quiet_one/history",
      `/profiles/by-wallet/${a.wallet}`,
    ]) {
      expect((await get(path)).status).toBe(404);
      expect((await get(path, other.cookie)).status).toBe(404);
    }
    expect((await get("/profiles/quiet_one", a.cookie)).status).toBe(200);
    expect((await get("/profiles/me", a.cookie)).status).toBe(200);
  });

  it("a hidden wallet is left out of the profile and can't be looked up by address", async () => {
    const a = await signIn();
    await put(a.cookie, { handle: "masked", walletVisibility: "hidden" });
    const pub = (await (await get("/profiles/masked")).json()) as Json;
    expect(pub.profile.wallet).toBeNull();
    expect(pub.profile.walletHidden).toBe(true);
    expect((await get(`/profiles/by-wallet/${a.wallet}`)).status).toBe(404);
    const own = (await (await get(`/profiles/by-wallet/${a.wallet}`, a.cookie)).json()) as Json;
    expect(own.profile.wallet).toBe(a.wallet);
  });

  it("serves a privacy change from other isolates within PRIVACY_LAG_MS", async () => {
    const a = await signIn();
    await put(a.cookie, { handle: "laggy" });
    const t0 = Date.now();
    expect((await targetByHandle(env.DB, "laggy", t0))?.profile?.wallet_visibility).toBe("public");
    // Another isolate's edit: the row changes but this isolate's cache wasn't told.
    await env.DB.prepare("UPDATE profiles SET wallet_visibility = 'hidden'").run();
    expect((await targetByHandle(env.DB, "laggy", t0 + 1000))?.profile?.wallet_visibility).toBe(
      "public",
    );
    expect(
      (await targetByHandle(env.DB, "laggy", t0 + PRIVACY_LAG_MS + 1))?.profile?.wallet_visibility,
    ).toBe("hidden");
  });

  it("answers junk handles with a 404 without a lookup, and limits public reads per IP", async () => {
    expect((await get("/profiles/x")).status).toBe(404);
    expect((await get("/profiles/has%20space")).status).toBe(404);
    // Fill this IP's window directly so the test doesn't depend on how fast 120 requests run.
    for (let i = 0; i < PUBLIC_READS_PER_MINUTE; i++)
      localLimit("profiles:ip:10.9.9.9", PUBLIC_READS_PER_MINUTE, 60);
    const res = await api("/api/v1/profiles/nobody_x", {
      headers: { "cf-connecting-ip": "10.9.9.9" },
    });
    expect(res.status).toBe(429);
    expect((await get("/profiles/nobody_x")).status).toBe(404);
  });

  it("FEATURE_PROFILES=off turns the routes into 404s", async () => {
    const res = await withEnv("/api/v1/profiles/someone", { FEATURE_PROFILES: "off" });
    expect(res.status).toBe(404);
    expect((await errorOf(res)).code).toBe("not_found");
    expect((await withEnv("/api/v1/profiles/me", { FEATURE_PROFILES: "off" })).status).toBe(404);
  });
});

describe("profile cards", () => {
  it("applies each owner's privacy for the viewer, in one lookup", async () => {
    const a = await signIn();
    const b = await signIn();
    const c = await signIn();
    const stranger = (await newWallet()).address;
    await put(a.cookie, { handle: "open_book", displayName: "Open Book", avatar: "ring-3" });
    await put(b.cookie, { handle: "masked_b", walletVisibility: "hidden" });
    await put(c.cookie, { handle: "quiet_c", profileVisibility: "private", hideFromBoards: true });

    const cards = await getProfileCards(env, [a.wallet, b.wallet, c.wallet, stranger, a.wallet]);
    expect(cards.size).toBe(4);
    expect(cards.get(a.wallet)).toEqual({
      wallet: a.wallet,
      handle: "open_book",
      displayName: "Open Book",
      avatar: "ring-3",
      walletHidden: false,
      private: false,
      hideFromBoards: false,
      href: "/u/open_book",
    });
    expect(cards.get(b.wallet)).toMatchObject({
      wallet: null,
      handle: "masked_b",
      walletHidden: true,
    });
    expect(cards.get(c.wallet)).toMatchObject({
      handle: "quiet_c",
      href: null,
      private: true,
      hideFromBoards: true,
    });
    expect(cards.get(stranger)).toMatchObject({ wallet: stranger, handle: null, avatar: "ring-0" });
    // The owner sees their own wallet.
    expect((await getProfileCards(env, [b.wallet], b.wallet)).get(b.wallet)?.wallet).toBe(b.wallet);
  });

  it("GET /profiles/cards never ties a hidden wallet to its handle", async () => {
    const a = await signIn();
    const b = await signIn();
    await put(a.cookie, { handle: "plain_a" });
    await put(b.cookie, { handle: "masked_b", walletVisibility: "hidden" });
    const res = await get(`/profiles/cards?wallets=${a.wallet},${b.wallet}`);
    expect(res.status).toBe(200);
    const { cards } = (await res.json()) as Json;
    expect(cards[a.wallet].handle).toBe("plain_a");
    expect(cards[b.wallet]).toMatchObject({
      handle: null,
      displayName: null,
      href: `/u/${b.wallet}`,
    });
    const own = (await (await get(`/profiles/cards?wallets=${b.wallet}`, b.cookie)).json()) as Json;
    expect(own.cards[b.wallet].handle).toBe("masked_b");
    expect((await get("/profiles/cards?wallets=nope")).status).toBe(400);
    expect((await get("/profiles/cards")).status).toBe(400);
  });

  it("an edit shows in cards straight away in this isolate", async () => {
    const a = await signIn();
    await put(a.cookie, { handle: "before_x" });
    expect((await getProfileCards(env, [a.wallet])).get(a.wallet)?.handle).toBe("before_x");
    await put(a.cookie, { displayName: "After" });
    expect((await getProfileCards(env, [a.wallet])).get(a.wallet)?.displayName).toBe("After");
  });
});

describe("stats from the rollup", () => {
  const PLAYER = "8vAsEStQmbaaNGyZipGjbhvbfYjarX9ZjK81ruUYtWTh";
  beforeEach(async () => {
    await resetDb();
    await applyTransactions(
      env.DB,
      TXS.map((t) => decodeTransaction(t)),
      "backfill",
    );
    await drain(env.DB, 1_796_400_000);
  });

  it("serves a wallet that never signed in, with its stats", async () => {
    const p = (await (await get(`/profiles/by-wallet/${PLAYER}`)).json()) as Json;
    expect(p.profile).toMatchObject({ handle: null, wallet: PLAYER });
    expect(p.profile.headline).toMatchObject({ tickets: 1, correct: 3, calls: 5, accuracy: 60 });
    const s = (await (await get(`/profiles/by-wallet/${PLAYER}/stats`)).json()) as Json;
    expect(s.stats.accuracy.byAsset.BTC).toEqual({ correct: 2, total: 2, pct: 100 });
    expect(s.stats.streak).toEqual({ current: 1, best: 1, history: [1] });
    // A wallet with no tickets and no profile doesn't exist here.
    expect((await get("/profiles/by-wallet/11111111111111111111111111111111")).status).toBe(404);
    expect((await get("/profiles/by-wallet/not-a-wallet")).status).toBe(400);
  });

  it("getPlayerTotals reads a few wallets cheaply and skips private profiles and hidden wallets", async () => {
    const totals = await getPlayerTotals(env, [PLAYER, "11111111111111111111111111111111"]);
    expect(totals.size).toBe(1);
    expect(totals.get(PLAYER)).toMatchObject({
      tickets: 1,
      calls: 5,
      correct: 3,
      accuracy: 60,
      btc: { correct: 2, total: 2 },
    });
    await env.DB.prepare(
      `INSERT INTO profiles (wallet, handle, avatar, profile_visibility, created_at, updated_at)
       VALUES (?, 'shy', 'ring-1', 'private', 1, 1)`,
    )
      .bind(PLAYER)
      .run();
    expect((await getPlayerTotals(env, [PLAYER])).size).toBe(0);
    expect((await getPlayerTotals(env, [PLAYER], PLAYER)).size).toBe(1);
    // A hidden wallet is skipped for everyone but its owner, even on a public profile.
    await env.DB.prepare(
      "UPDATE profiles SET profile_visibility = 'public', wallet_visibility = 'hidden' WHERE wallet = ?",
    )
      .bind(PLAYER)
      .run();
    expect((await getPlayerTotals(env, [PLAYER])).size).toBe(0);
    expect((await getPlayerTotals(env, [PLAYER], PLAYER)).size).toBe(1);
    await expect(
      getPlayerTotals(
        env,
        Array.from({ length: 91 }, (_, i) => `w${i}`),
      ),
    ).rejects.toThrow(RangeError);
  });

  it("serves series and history, and history follows wallet visibility", async () => {
    const week = (await (
      await get(`/profiles/by-wallet/${PLAYER}/stats/series?period=week`)
    ).json()) as Json;
    expect(week.points).toEqual([{ t: "2026-11-30", value: 60, correct: 3, calls: 5 }]);
    const day = (await (
      await get(`/profiles/by-wallet/${PLAYER}/stats/series?metric=tickets&span=7`)
    ).json()) as Json;
    expect(day.points).toHaveLength(7);
    expect((await get(`/profiles/by-wallet/${PLAYER}/stats/series?metric=nope`)).status).toBe(400);

    const h = (await (await get(`/profiles/by-wallet/${PLAYER}/history?limit=1`)).json()) as Json;
    expect(h.items[0]).toMatchObject({ state: "settled", score: 3, picks: 21, outcome: "lost" });
    expect(h.items[0].results).toEqual([false, true, true, false, true]);
    expect(h.items[0].entrySig).toBeTruthy();
    expect((await get(`/profiles/by-wallet/${PLAYER}/history?cursor=%%%`)).status).toBe(400);

    await env.DB.prepare(
      `INSERT INTO profiles (wallet, handle, avatar, wallet_visibility, created_at, updated_at)
       VALUES (?, 'hider', 'ring-1', 'hidden', 1, 1)`,
    )
      .bind(PLAYER)
      .run();
    clearProfileCache();
    const hidden = await get("/profiles/hider/history?limit=1");
    expect(hidden.headers.get("cache-control")).toBe("private, no-store");
    expect(await hidden.json()).toEqual({ items: [], nextCursor: null });
    expect(await (await get("/profiles/hider/history?cursor=%%%")).json()).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(await (await get("/profiles/hider/stats")).json()).toEqual({
      stats: null,
      updatedAt: null,
    });
    for (const period of ["day", "week"]) {
      const response = await get(`/profiles/hider/stats/series?period=${period}`);
      expect(await response.json()).toEqual({ metric: "accuracy", period, points: [] });
    }
    const identity = (await (await get("/profiles/hider")).json()) as Json;
    expect(identity.profile).toMatchObject({ handle: "hider", wallet: null, headline: null });
    expect((await get(`/profiles/by-wallet/${PLAYER}/history`)).status).toBe(404);
  });

  it("shows the hidden wallet owner the same history and stats as their personal dashboard", async () => {
    const owner = await signIn();
    await env.DB.batch([
      env.DB.prepare("UPDATE tickets SET owner = ? WHERE owner = ?").bind(owner.wallet, PLAYER),
      env.DB.prepare("UPDATE player_stats SET wallet = ? WHERE wallet = ?").bind(
        owner.wallet,
        PLAYER,
      ),
    ]);
    expect(
      (await put(owner.cookie, { handle: "mine_hidden", walletVisibility: "hidden" })).status,
    ).toBe(200);
    for (const suffix of ["/history", "/stats", "/stats/series?period=week"]) {
      const [handle, own] = await Promise.all([
        get(`/profiles/mine_hidden${suffix}`, owner.cookie),
        get(`/profiles/me${suffix}`, owner.cookie),
      ]);
      expect(handle.status).toBe(200);
      expect(await handle.json()).toEqual(await own.json());
    }
    const hiddenHistory = (await (
      await get("/profiles/mine_hidden/history", owner.cookie)
    ).json()) as Json;
    expect(hiddenHistory.items[0]).toMatchObject({ score: 3, picks: 21 });
    expect(hiddenHistory.items[0].ticket).toBeTruthy();
    expect(hiddenHistory.items[0].entrySig).toBeTruthy();
  });
});
