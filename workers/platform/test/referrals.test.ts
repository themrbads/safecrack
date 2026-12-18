// sharing-growth: referral links, attribution, abuse checks, qualification and rewards.
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REFERRAL_COOKIE, type SafecrackEvent } from "@safecrack/shared";
import type { Env } from "../src/lib/env";
import {
  backfillRewards,
  codeFor,
  ipBucket,
  ipPrefix,
  qualifyReferrals,
  REFERRAL_XP,
  REFERRER_BURST_PER_MINUTE,
  referralConsumer,
  sendRewards,
} from "../src/share/referrals";
import { mockRpc, randomAddress } from "./helpers";
import { call, fakeQueue, freshIp, seedRound, seedTicket, signIn } from "./share-helpers";

// biome-ignore lint/suspicious/noExplicitAny: response bodies in tests
type Json = any;
const now = () => Math.floor(Date.now() / 1000);

afterEach(() => vi.restoreAllMocks());

beforeEach(async () => {
  await env.DB.exec(
    "DELETE FROM referrals; DELETE FROM referral_codes; DELETE FROM referral_campaigns; DELETE FROM referral_rewards; DELETE FROM referral_flags; DELETE FROM referral_ip_buckets;",
  );
});

/** A referrer who opened their invites page from `ip`; returns their code and cookie. */
async function referrer(ip = freshIp()) {
  const r = await signIn(ip);
  const me = await call("/api/v1/referrals/me", { cookie: r.cookie, ip });
  expect(me.status).toBe(200);
  return { ...r, code: ((await me.json()) as Json).code as string };
}

async function claim(
  cookie: string,
  body: Json = {},
  ip = freshIp(),
  envOverride: Partial<Env> = {},
) {
  return call("/api/v1/referrals/claim", { cookie, body, ip, env: envOverride });
}

const status = (wallet: string) =>
  env.DB.prepare("SELECT status, reason, referrer FROM referrals WHERE referred = ?")
    .bind(wallet)
    .first<{ status: string; reason: string | null; referrer: string }>();

describe("referral codes and the /play/r landing", () => {
  it("gives one stable code per wallet", async () => {
    const w = randomAddress();
    const a = await codeFor(env, w, null);
    expect(a).toMatch(/^[2-9A-HJKMNP-TV-Z]{8}$/);
    expect(await codeFor(env, w, null)).toBe(a);
  });

  it("sets the first-touch cookie for a real code, and never replaces it", async () => {
    const { code } = await referrer();
    const res = await call(`/play/r/${code.toLowerCase()}`);
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${REFERRAL_COOKIE}=${code}`);
    expect(cookie).toContain("Max-Age=2592000");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const second = await call(`/play/r/${code}`, { cookie: `${REFERRAL_COOKIE}=ZZZZZZZZ` });
    expect(second.headers.get("set-cookie")).toBeNull();
  });

  it("lands normally on a bad or unknown code", async () => {
    for (const bad of ["nope", "%22%3Cscript%3E", "ABCDEFGH"]) {
      const res = await call(`/play/r/${bad}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(await res.text()).toContain('<div id="root">');
    }
    const check = (await (await call("/api/v1/referrals/code/ABCDEFGH")).json()) as Json;
    expect(check).toEqual({ valid: false, campaign: null });
  });

  it("hides the referral API when the flag is off", async () => {
    const r = await signIn();
    const off = { FEATURE_REFERRALS: "off" };
    expect((await call("/api/v1/referrals/me", { cookie: r.cookie, env: off })).status).toBe(404);
    expect((await claim(r.cookie, { code: "ABCDEFGH" }, freshIp(), off)).status).toBe(404);
  });
});

describe("attribution at sign-in", () => {
  it("attributes a new wallet from the cookie, first one wins", async () => {
    const a = await referrer();
    const b = await referrer();
    const me = await signIn();
    const res = await claim(`${me.cookie}; ${REFERRAL_COOKIE}=${a.code}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).status).toBe("pending");
    // A second attribution is ignored, cookie or body.
    const again = await claim(me.cookie, { code: b.code });
    expect(((await again.json()) as Json).code).toBe(a.code);
    expect((await status(me.address))?.referrer).toBe(a.address);
  });

  it("uses the app's stored code when the cookie is gone", async () => {
    const a = await referrer();
    const me = await signIn();
    const res = await claim(me.cookie, { code: a.code.toLowerCase() });
    expect(((await res.json()) as Json).status).toBe("pending");
  });

  it("rejects a self-referral and records why", async () => {
    const a = await referrer();
    const res = await claim(a.cookie, { code: a.code });
    expect(((await res.json()) as Json).reason).toBe("self_referral");
    expect((await status(a.address))?.status).toBe("rejected");
  });

  it("rejects a wallet from the referrer's own network (same IP bucket)", async () => {
    const a = await referrer("10.77.1.5");
    const me = await signIn();
    const res = await claim(me.cookie, { code: a.code }, "10.77.1.200");
    expect(((await res.json()) as Json).reason).toBe("same_ip_bucket");
  });

  it("rejects a linked wallet and an existing player", async () => {
    const a = await referrer();
    const linked = await signIn();
    const r1 = await claim(linked.cookie, { code: a.code, knownWallets: [a.address] });
    expect(((await r1.json()) as Json).reason).toBe("linked_wallet");
    const old = await signIn();
    await env.DB.prepare("UPDATE players SET created_at = ? WHERE wallet = ?")
      .bind(now() - 7200, old.address)
      .run();
    const r2 = await claim(old.cookie, { code: a.code });
    expect(((await r2.json()) as Json).reason).toBe("existing_player");
  });

  it("needs a valid Turnstile token for this site and the referral action before it writes", async () => {
    const seen: string[] = [];
    mockRpc({
      turnstile: (p) => {
        const body = p[0] as { secret: string; response: string };
        seen.push(body.response);
        return {
          success: body.response.endsWith("good-token"),
          hostname: body.response.startsWith("other-") ? "evil.test" : "safecrack.test",
          action: body.response.startsWith("faucet-") ? "faucet" : "referral",
        };
      },
    });
    const on = { TURNSTILE_SECRET: "s" };
    const a = await referrer();
    const me = await signIn();
    for (const turnstileToken of [
      undefined,
      "bad-token",
      "other-good-token",
      "faucet-good-token",
    ]) {
      const res = await claim(me.cookie, { code: a.code, turnstileToken }, freshIp(), on);
      expect(res.status).toBe(403);
      expect(await status(me.address)).toBeNull();
    }
    const ok = await claim(
      me.cookie,
      { code: a.code, turnstileToken: "good-token" },
      freshIp(),
      on,
    );
    expect(ok.status).toBe(200);
    expect((await status(me.address))?.status).toBe("pending");
    // Already attributed: no second check, so a retry after a dropped reply can't fail.
    const before = seen.length;
    expect((await claim(me.cookie, { code: a.code }, freshIp(), on)).status).toBe(200);
    expect(seen.length).toBe(before);
  });

  it("fails closed in production when Turnstile has no secret", async () => {
    const a = await referrer();
    const me = await signIn();
    const res = await claim(me.cookie, { code: a.code }, freshIp(), {
      ENVIRONMENT: "production",
      TURNSTILE_SECRET: undefined,
    });
    expect(res.status).toBe(503);
    expect(await status(me.address)).toBeNull();
  });

  it("answers 404 for an unknown code and writes nothing", async () => {
    const me = await signIn();
    expect((await claim(me.cookie, { code: "ABCDEFGH" })).status).toBe(404);
    expect((await claim(me.cookie, {})).status).toBe(400);
    expect(await status(me.address)).toBeNull();
  });

  it("refuses an ended campaign, and caps a campaign with 429", async () => {
    const a = await referrer();
    await env.DB.prepare(
      `INSERT INTO referral_campaigns (id, name, starts_at, ends_at, daily_cap, total_cap, created_at)
       VALUES ('old', 'Old', 0, 10, NULL, NULL, 0), ('small', 'Small', 0, NULL, 1, NULL, 0)`,
    ).run();
    await env.DB.prepare(
      "INSERT INTO referral_codes (code, wallet, campaign, created_at) VALUES ('XMDC2DE2', ?, 'old', 0)",
    )
      .bind(a.address)
      .run();
    const me = await signIn();
    const ended2 = await claim(me.cookie, { code: "XMDC2DE2" });
    expect(ended2.status).toBe(409);
    expect(await status(me.address)).toBeNull();

    // Campaign with a daily cap of 1 that already has one invite today.
    const small = (await (
      await call("/api/v1/referrals/code", { cookie: a.cookie, body: { campaign: "small" } })
    ).json()) as Json;
    await env.DB.prepare(
      `INSERT INTO referrals (referred, referrer, code, campaign, status, first_seen, created_at)
       VALUES (?, ?, ?, 'small', 'pending', ?, ?)`,
    )
      .bind(randomAddress(), a.address, small.code, now(), now())
      .run();
    const capped = await claim(me.cookie, { code: small.code });
    expect(capped.status).toBe(429);
    expect(await status(me.address)).toBeNull();
    // An ended campaign can't hand out new codes either.
    expect(
      (await call("/api/v1/referrals/code", { cookie: a.cookie, body: { campaign: "old" } }))
        .status,
    ).toBe(409);
  });

  it("counts a second friend right behind the first, and limits a burst (429)", async () => {
    const a = await referrer();
    const friends = [];
    for (let i = 0; i <= REFERRER_BURST_PER_MINUTE; i++) friends.push(await signIn());
    for (const f of friends.slice(0, REFERRER_BURST_PER_MINUTE)) {
      expect((await claim(f.cookie, { code: a.code })).status).toBe(200);
      expect((await status(f.address))?.status).toBe("pending");
    }
    const last = friends[REFERRER_BURST_PER_MINUTE] as (typeof friends)[number];
    const res = await claim(last.cookie, { code: a.code });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
    expect(await status(last.address)).toBeNull();
  });
});

describe("qualification and rewards", () => {
  it("qualifies only after an indexed ticket of the referred wallet's own, and rewards once", async () => {
    const a = await referrer();
    const me = await signIn();
    await claim(me.cookie, { code: a.code });
    const { queue, sent } = fakeQueue();
    const e = { ...env, EVENTS: queue };

    // A ticket someone else owns (even one that tails me) doesn't count.
    const { address: round } = await seedRound();
    await seedTicket(round, randomAddress(), { payer: me.address });
    expect(await qualifyReferrals(e, [me.address])).toBe(0);
    expect((await status(me.address))?.status).toBe("pending");

    const ticket = await seedTicket(round, me.address);
    expect(await qualifyReferrals(e, [me.address])).toBe(1);
    expect((await status(me.address))?.status).toBe("qualified");
    expect(sent).toHaveLength(1);
    const event = sent[0]?.events[0];
    expect(event?.id).toBe(`referral:${me.address}`);
    expect(event?.type).toBe("ReferralQualified");
    expect(event?.data).toMatchObject({
      referrer: a.address,
      referred: me.address,
      code: a.code,
      ticket,
    });

    // Twice is a no-op: no second qualification, no second event.
    expect(await qualifyReferrals(e, [me.address])).toBe(0);
    expect(await qualifyReferrals(e)).toBe(0);
    expect(await sendRewards(e)).toBe(0);
    expect(sent).toHaveLength(1);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM referral_rewards").first("n")).toBe(1);
  });

  it("writes the reward row with the status change, and repairs a qualified referral that lost it", async () => {
    const a = await referrer();
    const me = await signIn();
    await claim(me.cookie, { code: a.code });
    const { address: round } = await seedRound();
    await seedTicket(round, me.address);
    const { queue, sent } = fakeQueue();
    const failing = {
      ...env,
      EVENTS: { send: async () => Promise.reject(new Error("queue down")) },
    };
    expect(await qualifyReferrals(failing as unknown as Env, [me.address])).toBe(1);
    // Queue refused, but the reward is already stored (unsent), so the cron can deliver it.
    const stored = () =>
      env.DB.prepare("SELECT sent_at FROM referral_rewards WHERE referred = ?")
        .bind(me.address)
        .first<{ sent_at: number | null }>();
    expect(await stored()).toEqual({ sent_at: null });
    // Rows from before the batch: qualified, no reward. The job's repair makes it and sends it.
    await env.DB.prepare("DELETE FROM referral_rewards").run();
    expect(await stored()).toBeNull();
    await backfillRewards(env);
    expect(await stored()).toEqual({ sent_at: null });
    await backfillRewards(env);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM referral_rewards").first("n")).toBe(1);
    expect(await sendRewards({ ...env, EVENTS: queue })).toBe(1);
    expect(sent[0]?.events[0]?.id).toBe(`referral:${me.address}`);
  });

  it("pays the referrer XP once when the ReferralQualified event is consumed", async () => {
    const a = await referrer();
    const me = await signIn();
    await claim(me.cookie, { code: a.code });
    const { address: round } = await seedRound();
    await seedTicket(round, me.address);
    const { queue, sent } = fakeQueue();
    await qualifyReferrals({ ...env, EVENTS: queue }, [me.address]);
    const events = (sent[0]?.events ?? []) as SafecrackEvent[];
    expect(events[0]?.type).toBe("ReferralQualified");
    // Off: the event is left alone (progression flag aside, the referral flag gates it).
    await referralConsumer(events, { ...env, FEATURE_REFERRALS: "off" });
    const rows = () =>
      env.DB.prepare("SELECT amount, source, source_id FROM xp_ledger WHERE wallet = ?")
        .bind(a.address)
        .all<{ amount: number; source: string; source_id: string }>();
    expect((await rows()).results).toEqual([]);
    await referralConsumer(events, { ...env, FEATURE_REFERRALS: "on" });
    // Delivered twice: still one grant.
    await referralConsumer(events, { ...env, FEATURE_REFERRALS: "on" });
    expect((await rows()).results).toEqual([
      { amount: REFERRAL_XP, source: "quest", source_id: `referral.${me.address}` },
    ]);
    // The totals follow when the referrer already has progress.
    await env.DB.prepare(
      `INSERT INTO player_progress (wallet, rules_version, state, updated_at) VALUES (?, 1, '{}', 0)
       ON CONFLICT DO NOTHING`,
    )
      .bind(a.address)
      .run();
    const again = { ...events[0], id: "referral:other" } as SafecrackEvent;
    again.data = { ...(again.data as object), referred: randomAddress() } as never;
    await referralConsumer([again], { ...env, FEATURE_REFERRALS: "on" });
    const total = await env.DB.prepare(
      "SELECT xp_total, xp_quests FROM player_progress WHERE wallet = ?",
    )
      .bind(a.address)
      .first();
    expect(total).toEqual({ xp_total: REFERRAL_XP * 2, xp_quests: REFERRAL_XP * 2 });
  });

  it("qualifies from the events queue (TicketConfirmed) and resends a reward the queue refused", async () => {
    const a = await referrer();
    const me = await signIn();
    await claim(me.cookie, { code: a.code });
    const { address: round } = await seedRound();
    const ticket = await seedTicket(round, me.address);
    const failing = {
      ...env,
      FEATURE_REFERRALS: "on",
      EVENTS: {
        send: async () => {
          throw new Error("queue down");
        },
      } as unknown as Env["EVENTS"],
    };
    await referralConsumer(
      [
        {
          id: "sig:0:TicketConfirmed",
          type: "TicketConfirmed",
          version: 1,
          occurredAt: new Date().toISOString(),
          source: "chain",
          data: { pool: randomAddress(), roundId: "1", ticket, owner: me.address },
        },
      ],
      failing,
    );
    expect((await status(me.address))?.status).toBe("qualified");
    expect(
      await env.DB.prepare("SELECT sent_at FROM referral_rewards").first("sent_at"),
    ).toBeNull();
    const { queue, sent } = fakeQueue();
    expect(await sendRewards({ ...env, EVENTS: queue })).toBe(1);
    expect(sent[0]?.events[0]?.id).toBe(`referral:${me.address}`);
    expect(await sendRewards({ ...env, EVENTS: queue })).toBe(0);
  });

  it("flags a referrer whose qualified players all share one network, for an admin to review", async () => {
    const a = await referrer();
    const { address: round } = await seedRound();
    const bucket = await ipBucket(env, "10.99.0.1");
    for (let i = 0; i < 3; i++) {
      const w = randomAddress();
      await env.DB.prepare(
        `INSERT INTO referrals (referred, referrer, code, ip_bucket, status, first_seen, created_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      )
        .bind(w, a.address, a.code, bucket, now(), now())
        .run();
      await seedTicket(round, w);
    }
    const { queue } = fakeQueue();
    expect(await qualifyReferrals({ ...env, EVENTS: queue })).toBe(3);
    const flag = await env.DB.prepare("SELECT reason FROM referral_flags WHERE referrer = ?")
      .bind(a.address)
      .first("reason");
    expect(flag).toBe("one_ip_bucket");

    // Admin list: other wallets get 403, admins see it and can mark it.
    const admin = await signIn();
    expect((await call("/api/v1/referrals/admin/flags", { cookie: a.cookie })).status).toBe(403);
    const list = (await (
      await call("/api/v1/referrals/admin/flags", {
        cookie: admin.cookie,
        env: { ADMIN_WALLETS: `x, ${admin.address}` },
      })
    ).json()) as Json;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      referrer: a.address,
      reason: "one_ip_bucket",
      qualified: 3,
    });
    const mark = await call(`/api/v1/referrals/admin/flags/${a.address}`, {
      cookie: admin.cookie,
      body: { verdict: "ok" },
      env: { ADMIN_WALLETS: admin.address },
    });
    expect(mark.status).toBe(200);
  });

  it("shows counts on /referrals/me", async () => {
    const a = await referrer();
    const me = await signIn();
    await claim(me.cookie, { code: a.code });
    await claim(a.cookie, { code: a.code });
    const stats = (await (await call("/api/v1/referrals/me", { cookie: a.cookie })).json()) as Json;
    expect(stats.code).toBe(a.code);
    // a's own self-referral attempt counts as one rejected invite of a's.
    expect(stats.counts).toEqual({ pending: 1, qualified: 0, rejected: 1 });
    expect(stats).not.toHaveProperty("rejected");
  });
});

describe("IP buckets", () => {
  it("groups a /24 or a /48 and keys the hash", async () => {
    expect(ipPrefix("203.0.113.9")).toBe("203.0.113");
    expect(ipPrefix("2001:db8:abcd:12::1")).toBe("2001:db8:abcd");
    expect(ipPrefix("2001:db8::1")).toBe("2001:db8:0");
    expect(await ipBucket(env, "203.0.113.9")).toBe(await ipBucket(env, "203.0.113.200"));
    expect(await ipBucket(env, "203.0.113.9")).not.toBe(await ipBucket(env, "203.0.114.9"));
    expect(await ipBucket(env, "1.2.3.4")).not.toBe(
      await ipBucket({ NONCE_SECRET: "other" }, "1.2.3.4"),
    );
  });

  it("refuses to hash with the built-in key in production, but not in staging or dev", async () => {
    await expect(ipBucket({ ENVIRONMENT: "production" }, "1.2.3.4")).rejects.toMatchObject({
      code: "upstream_unavailable",
    });
    expect(await ipBucket({ ENVIRONMENT: "staging" }, "1.2.3.4")).toMatch(/^[0-9a-f]{16}$/);
    expect(await ipBucket({ ENVIRONMENT: "production", NONCE_SECRET: "s" }, "1.2.3.4")).toMatch(
      /^[0-9a-f]{16}$/,
    );
  });
});
