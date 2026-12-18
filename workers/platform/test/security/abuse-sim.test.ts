// Attacker simulations (ADR 0036 A): 200 wallets from one network, a referral ring, a faucet
// drain loop. The rule is hold, never ban: refusals say why and come with an end.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  dueHolds,
  faucetGuard,
  FAUCET_DAILY_SENDS,
  FAUCET_WALLETS_PER_HASH_PER_DAY,
  holdReward,
  HOLD_SCORE,
  inReferralRing,
  judgeReferral,
  recordSignal,
  REFERRAL_HOLD_SECS,
  REFERRAL_PER_CLUSTER,
  REFERRAL_PER_HASH_PER_DAY,
  riskOf,
  scoreOf,
} from "../../src/security/abuse";
import { ipHash } from "../../src/security/ip-hash";
import { randomAddress } from "../helpers";
import { player } from "../safety-helpers";
import { callWith, chainMock, useHotKey } from "./helpers";

const ON = { FEATURE_ABUSE_RULES: "on" };
const NOW = Math.floor(Date.now() / 1000);

describe("daily salted IP hash", () => {
  it("is stable inside a day, differs across days and addresses, and never holds the address", async () => {
    const a = await ipHash(env, "203.0.113.7", "2026-12-07");
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(await ipHash(env, "203.0.113.7", "2026-12-07")).toBe(a);
    expect(await ipHash(env, "203.0.113.7", "2026-12-08")).not.toBe(a);
    expect(await ipHash(env, "203.0.113.8", "2026-12-07")).not.toBe(a);
    expect(a).not.toContain("203");
    expect(await ipHash({}, "203.0.113.7", "2026-12-07")).toBeNull(); // no secret: no hash, no IP rules
    expect(await ipHash(env, "local", "2026-12-07")).toBeNull();
  });
});

describe("faucet guard", () => {
  useHotKey();
  const faucet = (owner: string, ip: string) =>
    callWith("/api/v1/game/faucet", ON, { body: { owner }, ip });

  it("does nothing while FEATURE_ABUSE_RULES is off", async () => {
    chainMock();
    for (let i = 0; i < FAUCET_WALLETS_PER_HASH_PER_DAY + 3; i++) {
      const res = await callWith(
        "/api/v1/game/faucet",
        {},
        { body: { owner: randomAddress() }, ip: "10.40.0.9" },
      );
      expect(res.status).toBe(200);
    }
    const n = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM abuse_signals WHERE signal = 'faucet_claim'",
    ).first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it("a farm of wallets from one network: the first ten are paid, the rest wait until tomorrow", async () => {
    chainMock();
    let paid = 0;
    let refused = 0;
    for (let i = 0; i < 60; i++) {
      const res = await faucet(randomAddress(), "10.40.1.1");
      if (res.status === 200) paid++;
      else {
        refused++;
        expect(res.status).toBe(429);
        expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(
          /try again tomorrow/i,
        );
      }
    }
    expect(paid).toBe(FAUCET_WALLETS_PER_HASH_PER_DAY);
    expect(refused).toBe(60 - FAUCET_WALLETS_PER_HASH_PER_DAY);
    const hash = await ipHash(env, "10.40.1.1", new Date().toISOString().slice(0, 10));
    const row = await env.DB.prepare(
      "SELECT COUNT(DISTINCT wallet) AS n FROM abuse_signals WHERE ip_hash = ?1 AND signal = 'faucet_claim'",
    )
      .bind(hash)
      .first<{ n: number }>();
    expect(row?.n).toBe(FAUCET_WALLETS_PER_HASH_PER_DAY);
  });

  it("a different network is not affected by that one", async () => {
    chainMock();
    expect((await faucet(randomAddress(), "10.40.2.1")).status).toBe(200);
  });

  it("drain loop: the global daily cap stops everyone, and a failed send gives the slot back", async () => {
    chainMock({
      sendTransaction: () => {
        throw new Error("node is behind");
      },
    });
    const wallet = randomAddress();
    const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName("budget:faucet-daily"));
    const before = await stub.hit(FAUCET_DAILY_SENDS, 86400); // earlier tests already spent some
    expect((await faucet(wallet, "10.40.3.1")).status).not.toBe(200);
    // The failed send returned its slot to the global budget: only our two probes were spent.
    const after = await stub.hit(FAUCET_DAILY_SENDS, 86400);
    expect(after.remaining).toBe(before.remaining - 1);
    // Fill it to the brim: the next claim is a clean 503 with a retry time, not a crash.
    for (let done = 0; done < FAUCET_DAILY_SENDS; done += 250) {
      await Promise.all(Array.from({ length: 250 }, () => stub.hit(FAUCET_DAILY_SENDS, 86400)));
    }
    const res = await faucet(randomAddress(), "10.40.3.2");
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBeTruthy();
  });

  it("a wallet at the hold score is paused with a reason, listed for a person, and not banned", async () => {
    chainMock();
    const wallet = randomAddress();
    await recordSignal(env, { wallet, signal: "referral_ring" }, NOW);
    expect((await riskOf(env, wallet)).level).toBe("hold");
    const res = await faucet(wallet, "10.40.4.1");
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(/paused/i);
    const held = await env.DB.prepare("SELECT status, kind FROM abuse_holds WHERE wallet = ?1")
      .bind(wallet)
      .first<{ status: string; kind: string }>();
    expect(held).toEqual({ status: "held", kind: "faucet" });
    // Direct calls too: the guard is the only thing in the way.
    await expect(faucetGuard({ ...env, ...ON }, wallet, "10.40.4.1")).rejects.toThrow(/paused/);
  });
});

describe("riskOf and holds", () => {
  it("adds weights over the window, ignores zero-weight claims, and old signals age out", async () => {
    const wallet = randomAddress();
    await recordSignal(env, { wallet, signal: "faucet_claim", weight: 0 }, NOW);
    await recordSignal(env, { wallet, signal: "faucet_many_wallets" }, NOW);
    expect((await riskOf(env, wallet)).score).toBe(5);
    expect((await riskOf(env, wallet)).level).toBe("watch");
    await recordSignal(env, { wallet, signal: "faucet_many_wallets" }, NOW); // same day, same ref: deduped
    expect((await riskOf(env, wallet)).score).toBe(5);
    await recordSignal(env, { wallet, signal: "reward_burst", ref: "x" }, NOW);
    expect((await riskOf(env, wallet)).level).toBe("hold");
    const old = randomAddress();
    await recordSignal(env, { wallet: old, signal: "referral_ring" }, NOW - 9 * 86400);
    expect((await riskOf(env, old)).level).toBe("ok");
    expect(scoreOf([{ signal: "a", weight: HOLD_SCORE }]).level).toBe("hold");
  });

  it("a timer hold comes due, a person hold never does", async () => {
    const w = randomAddress();
    await holdReward(
      env,
      { wallet: w, kind: "referral", ref: "r1", reason: "waiting", releaseAt: NOW - 1 },
      NOW - 100,
    );
    await holdReward(
      env,
      { wallet: w, kind: "referral", ref: "r2", reason: "ring", releaseAt: null },
      NOW - 100,
    );
    await holdReward(env, { wallet: w, kind: "referral", ref: "r1", reason: "again" }, NOW); // idempotent
    const due = await dueHolds(env, "referral", NOW);
    expect(due.filter((d) => d.wallet === w).map((d) => d.ref)).toEqual(["r1"]);
  });
});

describe("referral rules", () => {
  const base = {
    referrer: "A",
    referred: "B",
    referredPlayDays: 3,
    qualifiedAt: NOW - 2 * 86400,
    rewardsForHashToday: 0,
    rewardsForCluster: 0,
    edges: [] as { referrer: string; referred: string }[],
  };

  it("counts only after three different play days and a 24-hour hold", () => {
    expect(judgeReferral({ ...base, referredPlayDays: 2, qualifiedAt: null }, NOW)).toEqual({
      status: "pending",
      reason: "needs_play_days",
    });
    expect(judgeReferral({ ...base, qualifiedAt: NOW - 60 }, NOW)).toMatchObject({
      status: "hold",
      reason: "waiting",
      releaseAt: NOW - 60 + REFERRAL_HOLD_SECS,
    });
    expect(judgeReferral(base, NOW)).toEqual({ status: "eligible" });
  });

  it("caps rewards per network and per cluster, holding instead of denying", () => {
    expect(
      judgeReferral({ ...base, rewardsForHashToday: REFERRAL_PER_HASH_PER_DAY }, NOW),
    ).toMatchObject({ status: "hold", reason: "same_network_cap" });
    expect(judgeReferral({ ...base, rewardsForCluster: REFERRAL_PER_CLUSTER }, NOW)).toMatchObject({
      status: "hold",
      reason: "cluster_cap",
    });
  });

  it("denies self-referral and a ring A -> B -> C -> A", () => {
    expect(judgeReferral({ ...base, referred: "A" }, NOW)).toEqual({
      status: "denied",
      reason: "self_referral",
    });
    const edges = [
      { referrer: "A", referred: "B" },
      { referrer: "B", referred: "C" },
    ];
    expect(inReferralRing("A", edges)).toBe(false);
    expect(judgeReferral({ ...base, referrer: "C", referred: "A", edges }, NOW)).toEqual({
      status: "denied",
      reason: "ring",
    });
    expect(inReferralRing("C", [...edges, { referrer: "C", referred: "A" }])).toBe(true);
  });
});

describe("admin holds routes", () => {
  it("are 404 while the flag is off, admin-only when on, and release or claw back once", async () => {
    const admin = await player();
    const other = await player();
    const wallet = randomAddress();
    await holdReward(env, { wallet, kind: "referral", ref: "route-test", reason: "ring" }, NOW);
    const withAdmin = { ...ON, ADMIN_WALLETS: admin.wallet };
    expect((await callWith("/api/v1/admin/abuse/holds", {}, { cookie: admin.cookie })).status).toBe(
      404,
    );
    expect(
      (await callWith("/api/v1/admin/abuse/holds", withAdmin, { cookie: other.cookie })).status,
    ).toBe(403);
    expect((await callWith("/api/v1/admin/abuse/holds", withAdmin)).status).toBe(401);
    const list = (await (
      await callWith("/api/v1/admin/abuse/holds", withAdmin, { cookie: admin.cookie })
    ).json()) as { items: { id: number; wallet: string }[] };
    const mine = list.items.find((i) => i.wallet === wallet);
    expect(mine).toBeTruthy();
    const post = (status: string) =>
      callWith(`/api/v1/admin/abuse/holds/${mine?.id}`, withAdmin, {
        body: { status },
        cookie: admin.cookie,
      });
    expect((await post("clawback")).status).toBe(200);
    expect((await post("released")).status).toBe(404); // already decided
    const risk = await callWith(`/api/v1/admin/abuse/risk/${wallet}`, withAdmin, {
      cookie: admin.cookie,
    });
    expect(risk.status).toBe(200);
  });
});
