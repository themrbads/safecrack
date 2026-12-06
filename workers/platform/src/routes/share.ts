// Owned by workstream: sharing-growth. Share previews and referrals under /api/v1.
//   GET  /share/preview?path=/play/vault/76   title, text and card URL for a share link
//   GET  /referrals/code/:code                is this invite code real (public)
//   GET  /referrals/me                        my invite code and how my invites are doing
//   POST /referrals/code {campaign}           my code for a live campaign
//   POST /referrals/claim {code?, turnstileToken?, knownWallets?}   attribute me (once)
//   GET  /referrals/admin/flags               referrers to review (ADMIN_WALLETS only)
//   POST /referrals/admin/flags/:referrer {verdict}
// Blinks live in src/share/actions.ts; /og cards and page tags in src/share/og.ts.
import { normalizeReferralCode, REFERRAL_COOKIE } from "@safecrack/shared";
import { Hono, type MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { requireSession } from "../auth/session";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit, rateLimit } from "../lib/rate-limit";
import { verifyTurnstile } from "../lib/turnstile";
import { jsonBody, zAddress } from "../lib/validate";
import { actionRoutes } from "../share/actions";
import { cardRef, DEFAULT_IMAGE, referralsOn, shareOn } from "../share/og";
import {
  campaignById,
  campaignLive,
  claimReferral,
  codeFor,
  codeRow,
  inviteStats,
  ipBucket,
  qualifyReferrals,
  rememberBucket,
} from "../share/referrals";
import { metaForPath, playerPreviewPath } from "../share/targets";

export const shareRoutes = new Hono<AppBindings>();

const ip = (c: { req: { header(n: string): string | undefined } }) =>
  c.req.header("cf-connecting-ip") ?? "local";

const needShare: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!shareOn(c.env)) throw new ApiException("not_found", "Route not found");
  await next();
};
const needReferrals: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!referralsOn(c.env)) throw new ApiException("not_found", "Route not found");
  await next();
};
const needAdmin: MiddlewareHandler<AppBindings> = async (c, next) => {
  const admins = (c.env.ADMIN_WALLETS ?? "")
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean);
  if (!admins.includes(c.get("wallet") as string))
    throw new ApiException("forbidden", "Admins only");
  await next();
};

shareRoutes.route("/", actionRoutes);

describeRoute({
  method: "get",
  path: "/api/v1/share/preview",
  summary: "Title, text and card for a share link",
  tags: ["share"],
});
shareRoutes.get("/share/preview", needShare, async (c) => {
  localLimit(`share:preview:${ip(c)}`, 60, 60);
  const url = new URL(c.req.url);
  const raw = c.req.query("path") ?? "";
  if (!raw.startsWith("/play/") || raw.length > 300)
    throw new ApiException("bad_request", "path must start with /play/");
  const target = new URL(raw, url.origin);
  const meta = await metaForPath(c.env, target.pathname, target.searchParams);
  if (playerPreviewPath(target.pathname, target.searchParams))
    c.header("cache-control", "private, no-store");
  const card =
    meta.cardId && meta.model ? await cardRef(url.origin, meta.cardId, meta.model) : null;
  return c.json({
    url: target.toString(),
    title: meta.title,
    description: meta.description,
    image: card ? card.url : `${url.origin}${DEFAULT_IMAGE}`,
    cardId: meta.cardId,
  });
});

describeRoute({
  method: "get",
  path: "/api/v1/referrals/code/{code}",
  summary: "Is this invite code real",
  tags: ["referrals"],
});
shareRoutes.get("/referrals/code/:code", needReferrals, async (c) => {
  localLimit(`ref:code:${ip(c)}`, 60, 60);
  const code = normalizeReferralCode(c.req.param("code"));
  const row = code ? await codeRow(c.env, code) : null;
  if (!row) return c.json({ valid: false, campaign: null });
  const campaign = row.campaign ? await campaignById(c.env, row.campaign) : null;
  // The referrer's wallet stays private: an invite page doesn't say who sent it.
  return c.json({
    valid: !campaign || campaignLive(campaign),
    campaign: campaign ? { name: campaign.name, live: campaignLive(campaign) } : null,
  });
});

describeRoute({
  method: "get",
  path: "/api/v1/referrals/me",
  summary: "My invite code and invite counts",
  tags: ["referrals"],
});
shareRoutes.get("/referrals/me", needReferrals, requireSession, async (c) => {
  const wallet = c.get("wallet") as string;
  localLimit(`ref:me:${wallet}`, 30, 60);
  const bucket = await ipBucket(c.env, ip(c));
  c.executionCtx.waitUntil(rememberBucket(c.env, wallet, bucket));
  // Lazy check, so the page is current even if the queue is behind.
  const pending = await c.env.DB.prepare(
    "SELECT referred FROM referrals WHERE referrer = ? AND status = 'pending' ORDER BY first_seen DESC LIMIT 50",
  )
    .bind(wallet)
    .all<{ referred: string }>();
  await qualifyReferrals(
    c.env,
    pending.results.map((r) => r.referred),
  );
  return c.json(await inviteStats(c.env, wallet));
});

const CodeBody = z.object({ campaign: z.string().min(1).max(64) });
describeRoute({
  method: "post",
  path: "/api/v1/referrals/code",
  summary: "My code for a live campaign",
  tags: ["referrals"],
});
shareRoutes.post(
  "/referrals/code",
  needReferrals,
  requireSession,
  jsonBody(CodeBody),
  async (c) => {
    const wallet = c.get("wallet") as string;
    await rateLimit(c.env, `ref:code:${wallet}`, 10, 3600);
    const { campaign: id } = c.req.valid("json");
    const campaign = await campaignById(c.env, id);
    if (!campaign) throw new ApiException("not_found", "Unknown campaign");
    if (!campaignLive(campaign)) throw new ApiException("conflict", "This campaign isn't running");
    c.executionCtx.waitUntil(ipBucket(c.env, ip(c)).then((b) => rememberBucket(c.env, wallet, b)));
    return c.json({ code: await codeFor(c.env, wallet, campaign.id), campaign: campaign.id });
  },
);

const ClaimBody = z.object({
  code: z.string().max(32).optional(),
  turnstileToken: z.string().max(4096).optional(),
  knownWallets: z.array(zAddress).max(20).optional(),
});
describeRoute({
  method: "post",
  path: "/api/v1/referrals/claim",
  summary: "Attribute this wallet to an invite (first one wins)",
  tags: ["referrals"],
});
shareRoutes.post(
  "/referrals/claim",
  needReferrals,
  requireSession,
  jsonBody(ClaimBody),
  async (c) => {
    const wallet = c.get("wallet") as string;
    const body = c.req.valid("json");
    // The cookie set by /play/r/<code> is the first touch; the body carries the app's
    // localStorage copy for browsers that dropped the cookie.
    const code =
      normalizeReferralCode(getCookie(c, REFERRAL_COOKIE)) ?? normalizeReferralCode(body.code);
    if (!code) throw new ApiException("bad_request", "No invite code");
    await rateLimit(c.env, `ref:claim:ip:${ip(c)}`, 10, 3600);
    const existing = await c.env.DB.prepare("SELECT 1 AS ok FROM referrals WHERE referred = ?")
      .bind(wallet)
      .first();
    if (!existing) {
      await verifyTurnstile(c.env, {
        token: body.turnstileToken,
        ip: ip(c),
        hostname: new URL(c.req.url).hostname,
        action: "referral",
      });
    }
    const bucket = await ipBucket(c.env, ip(c));
    const referral = await claimReferral(c.env, {
      wallet,
      code,
      bucket,
      knownWallets: body.knownWallets ?? [],
    });
    c.executionCtx.waitUntil(rememberBucket(c.env, wallet, bucket));
    if (referral.status === "pending") await qualifyReferrals(c.env, [wallet]);
    const now = await c.env.DB.prepare("SELECT status, reason FROM referrals WHERE referred = ?")
      .bind(wallet)
      .first<{ status: string; reason: string | null }>();
    return c.json({
      status: now?.status ?? referral.status,
      reason: now?.reason ?? referral.reason,
      code: referral.code,
    });
  },
);

describeRoute({
  method: "get",
  path: "/api/v1/referrals/admin/flags",
  summary: "Referrers flagged for review",
  tags: ["referrals"],
});
shareRoutes.get("/referrals/admin/flags", needReferrals, requireSession, needAdmin, async (c) => {
  const open = c.req.query("all") !== "1";
  const { results } = await c.env.DB.prepare(
    `SELECT f.referrer, f.reason, f.details, f.created_at, f.reviewed_at, f.reviewed_by, f.verdict,
       (SELECT COUNT(*) FROM referrals r WHERE r.referrer = f.referrer AND r.status = 'qualified') AS qualified
     FROM referral_flags f ${open ? "WHERE f.reviewed_at IS NULL" : ""} ORDER BY f.created_at DESC LIMIT 100`,
  ).all<{ details: string | null }>();
  return c.json({
    items: results.map((r) => ({ ...r, details: r.details ? JSON.parse(r.details) : null })),
  });
});

const VerdictBody = z.object({ verdict: z.enum(["ok", "abuse"]) });
shareRoutes.post(
  "/referrals/admin/flags/:referrer",
  needReferrals,
  requireSession,
  needAdmin,
  jsonBody(VerdictBody),
  async (c) => {
    const res = await c.env.DB.prepare(
      "UPDATE referral_flags SET verdict = ?, reviewed_at = ?, reviewed_by = ? WHERE referrer = ? RETURNING referrer",
    )
      .bind(
        c.req.valid("json").verdict,
        Math.floor(Date.now() / 1000),
        c.get("wallet"),
        c.req.param("referrer"),
      )
      .first();
    if (!res) throw new ApiException("not_found", "No flag for that referrer");
    return c.json({ ok: true });
  },
);
