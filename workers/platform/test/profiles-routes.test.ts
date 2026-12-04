// Profile routes: sign-in, handle rules, edits only by the owner, privacy, the feature flag, and
// stats / series / history served from the rollup's rows.
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { applyTransactions } from "../src/indexer/apply";
import { decodeTransaction } from "../src/indexer/decode";
import worker from "../src/index";
import { drain, STATS_TABLES } from "../src/profiles/rollup";
import { clearProfileCache } from "../src/profiles/store";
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
  await env.DB.batch(["profiles", ...STATS_TABLES].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  clearProfileCache();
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

  it("FEATURE_PROFILES=off turns the routes into 404s", async () => {
    const res = await withEnv("/api/v1/profiles/someone", { FEATURE_PROFILES: "off" });
    expect(res.status).toBe(404);
    expect((await errorOf(res)).code).toBe("not_found");
    expect((await withEnv("/api/v1/profiles/me", { FEATURE_PROFILES: "off" })).status).toBe(404);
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
    const hidden = (await (await get("/profiles/hider/history")).json()) as Json;
    expect(hidden.items[0]).toMatchObject({
      score: 3,
      ticket: null,
      entrySig: null,
      claimSig: null,
    });
  });
});
