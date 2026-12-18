// Admin writes need a sign-in under 10 minutes old and leave an admin_audit row (FEATURE_ADMIN_FRESH_SIGNIN).
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { hashToken, SESSION_COOKIE } from "../../src/auth/session";
import { player } from "../safety-helpers";
import { callWith } from "./helpers";

const ON = { FEATURE_ADMIN_FRESH_SIGNIN: "on", FEATURE_ABUSE_RULES: "on" };

async function age(cookie: string, secs: number) {
  const token = cookie.slice(SESSION_COOKIE.length + 1);
  await env.DB.prepare("UPDATE sessions SET created_at = created_at - ?1 WHERE id = ?2")
    .bind(secs, await hashToken(token))
    .run();
}

describe("fresh sign-in for admin writes", () => {
  const post = (admin: { wallet: string; cookie: string }, flags: Record<string, string>) =>
    callWith(
      "/api/v1/admin/abuse/holds/999999",
      { ...flags, ADMIN_WALLETS: admin.wallet },
      { body: { status: "released" }, cookie: admin.cookie },
    );

  it("does nothing while the flag is off (an old session still reaches the handler)", async () => {
    const admin = await player();
    await age(admin.cookie, 3600);
    expect((await post(admin, { FEATURE_ABUSE_RULES: "on" })).status).toBe(404); // handler: no such hold
  });

  it("refuses a write on a session older than 10 minutes and asks for a new sign-in", async () => {
    const admin = await player();
    await age(admin.cookie, 11 * 60);
    const res = await post(admin, ON);
    expect(res.status).toBe(401);
    const err = (await res.json()) as { error: { details: { reason: string }; message: string } };
    expect(err.error.details.reason).toBe("fresh_signin");
    expect(err.error.message).toMatch(/sign in again/i);
  });

  it("reads of admin lists stay on the normal session", async () => {
    const admin = await player();
    await age(admin.cookie, 3600);
    const res = await callWith(
      "/api/v1/admin/abuse/holds",
      { ...ON, ADMIN_WALLETS: admin.wallet },
      { cookie: admin.cookie },
    );
    expect(res.status).toBe(200);
  });

  it("a fresh session writes one audit row with the wallet, route and status, and no body", async () => {
    const admin = await player();
    const res = await post(admin, ON); // handler answers 404 (no such hold): not audited
    expect(res.status).toBe(404);
    const none = await env.DB.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE wallet = ?1")
      .bind(admin.wallet)
      .first<{ n: number }>();
    expect(none?.n).toBe(0);
    // A successful admin write: release a real hold.
    await env.DB.prepare(
      "INSERT INTO abuse_holds (wallet, kind, ref, reason, created_at) VALUES ('w1','referral','audit-test','x',0)",
    ).run();
    const id = (
      await env.DB.prepare("SELECT id FROM abuse_holds WHERE ref = 'audit-test'").first<{
        id: number;
      }>()
    )?.id;
    const ok = await callWith(
      `/api/v1/admin/abuse/holds/${id}`,
      { ...ON, ADMIN_WALLETS: admin.wallet },
      { body: { status: "released" }, cookie: admin.cookie },
    );
    expect(ok.status).toBe(200);
    const rows = await env.DB.prepare("SELECT * FROM admin_audit WHERE wallet = ?1")
      .bind(admin.wallet)
      .all<{ method: string; path: string; status: number }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({
      method: "POST",
      path: `/api/v1/admin/abuse/holds/${id}`,
      status: 200,
    });
    expect(JSON.stringify(rows.results)).not.toContain("released");
  });

  it("without a session the route's own 401 answers, as before", async () => {
    const res = await callWith("/api/v1/admin/abuse/holds/1", ON, { body: { status: "released" } });
    expect(res.status).toBe(401);
  });
});
