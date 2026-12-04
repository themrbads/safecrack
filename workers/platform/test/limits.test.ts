// Global budgets, refunds and the hot-key loader: the brakes on what callers can make us spend.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SIGNIN_PER_IP_PER_MINUTE } from "../src/routes/auth";
import { ApiException } from "../src/lib/errors";
import { rateLimit, refundLimit, spendBudget } from "../src/lib/rate-limit";
import { getHotKey } from "../src/lib/solana/hot-key";
import { api, apiWithEnv, errorOf, newWallet, signText } from "./helpers";

describe("global budgets", () => {
  it("cap the total per day however many wallets or IPs are used, with a 503", async () => {
    await spendBudget(env, "test-a", 2);
    await spendBudget(env, "test-a", 2);
    const err = await spendBudget(env, "test-a", 2).catch((e) => e);
    expect(err).toBeInstanceOf(ApiException);
    expect((err as ApiException).code).toBe("upstream_unavailable");
  });

  it("refundLimit gives back one hit", async () => {
    await rateLimit(env, "test-b", 1, 60);
    await refundLimit(env, "test-b");
    await expect(rateLimit(env, "test-b", 1, 60)).resolves.toMatchObject({ ok: true });
    await expect(rateLimit(env, "test-b", 1, 60)).rejects.toBeInstanceOf(ApiException);
  });
});

describe("sign-in limits", () => {
  it(`allows ${SIGNIN_PER_IP_PER_MINUTE} signed sign-ins a minute per network address`, async () => {
    const attempt = async () => {
      const wallet = await newWallet();
      const start = await api("/api/v1/auth/nonce", { body: { address: wallet.address } });
      const { message } = (await start.json()) as { message: string };
      return api("/api/v1/auth/verify", {
        body: { address: wallet.address, message, signature: await signText(wallet, message) },
        headers: { "cf-connecting-ip": "10.8.0.1" },
      });
    };
    for (let i = 0; i < SIGNIN_PER_IP_PER_MINUTE; i++) expect((await attempt()).status).toBe(200);
    expect((await attempt()).status).toBe(429);
  });

  it("fails clearly without NONCE_SECRET", async () => {
    const res = await apiWithEnv(
      "/api/v1/auth/nonce",
      { NONCE_SECRET: undefined },
      { address: (await newWallet()).address },
    );
    expect(res.status).toBe(503);
    expect((await errorOf(res)).message).toMatch(/NONCE_SECRET/);
  });
});

describe("hot key loader", () => {
  it("never echoes a malformed secret and retries after a failure", async () => {
    const secretish = "[1,2,oops-this-is-the-secret";
    const err = (await getHotKey({ HOT_KEY: secretish }).catch((e) => e)) as Error;
    expect(err.message).not.toContain("oops");
    expect(err.message).toBe("HOT_KEY is not a JSON array of 64 bytes");
    // The failed parse isn't cached: a good key works straight after.
    await expect(getHotKey(env)).resolves.toHaveProperty("address");
  });
});
