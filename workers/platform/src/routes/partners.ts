// Owned by workstream: partners. /api/v1/partners/* (apply and the partner's own dashboard),
// /api/v1/p/:slug (the public, branded read), /api/v1/admin/partners/* (approvals).
// Flag: anything but FEATURE_PARTNERS=on turns every route here into a 404.
// Privacy: no response carries a wallet. People are shown as profile cards (`wallet` is null when
// the owner hid it), and analytics are counts with every cell under 5 players hidden.
import {
  accentProblem,
  type CampaignStatus,
  PARTNER_LIMITS,
  PARTNER_SCOPES,
  resolveAccent,
  zAddMember,
  zAdminAnnouncementDecision,
  zAdminCampaignDecision,
  zAdminDecision,
  zAnnouncementBody,
  zApplyPartner,
  zCampaignRequest,
  zKeyGrant,
  zRewardConfig,
  zUpdateBrand,
} from "@safecrack/shared/partners";
import { isAddress } from "@solana/kit";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/session";
import { isAdminWallet } from "../communities/store";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { rateLimit, refundLimit } from "../lib/rate-limit";
import { verifyTurnstile } from "../lib/turnstile";
import { jsonBody } from "../lib/validate";
import { getProfileCards } from "../profiles/cards";
import {
  adminAnnouncementQueue,
  createAnnouncement,
  decideAnnouncement,
  listAnnouncements,
} from "../partners/announcements";
import { bump, campaignAnalytics, campaignForViews } from "../partners/analytics";
import {
  adminCampaignQueue,
  adminDecideCampaign,
  cancelCampaign,
  campaignById,
  fundingProof,
  listCampaigns,
  parseRewards,
  publicCampaigns,
  requestCampaign,
  setRewards,
} from "../partners/campaigns";
import { partnersOn } from "../partners/flag";
import { grantScopes, listGrants } from "../partners/keys";
import {
  addEditor,
  applyPartner,
  decide,
  type PartnerRow,
  parseLinks,
  partnerBySlug,
  publicView,
  readLogo,
  requireMember,
  setLogo,
  updateBrand,
  PARTNER_COLUMNS,
} from "../partners/store";
import { viewerOf } from "../communities/viewer";
import { nowSecs } from "../lib/db";

export const partnerRoutes = new Hono<AppBindings>();
type C = Context<AppBindings>;

const flag: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!partnersOn(c.env)) throw new ApiException("not_found", "Route not found");
  await next();
};
partnerRoutes.use("/partners", flag);
partnerRoutes.use("/partners/*", flag);
partnerRoutes.use("/p/*", flag);
partnerRoutes.use("/admin/partners", flag);
partnerRoutes.use("/admin/partners/*", flag);

const me = (c: C) => c.get("wallet") as string;
const ip = (c: C) => c.req.header("cf-connecting-ip") ?? "local";
const slugOf = (c: C) => (c.req.param("slug") ?? "").toLowerCase();
const doc = (
  method: "get" | "post" | "put" | "delete",
  path: string,
  summary: string,
  extra: { body?: z.ZodType; auth?: boolean } = {},
) => describeRoute({ method, path: `/api/v1${path}`, summary, tags: ["partners"], ...extra });

const requireAdmin: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!isAdminWallet(c.env, c.get("wallet"))) {
    // Same answer as a route that doesn't exist: the admin area is not advertised.
    throw new ApiException("not_found", "Route not found");
  }
  await next();
};

/** A team-visible view of a partner row: status, brand and warnings; never the owner's wallet. */
function teamView(p: PartnerRow, hasLogo: boolean) {
  const a = resolveAccent(p.accent);
  return {
    slug: p.slug,
    name: p.name,
    kind: p.kind,
    status: p.status,
    tagline: p.tagline,
    description: p.description,
    links: parseLinks(p.links),
    accent: p.accent,
    shownAccent: a.accent,
    accentWarning: p.accent ? accentProblem(p.accent) : null,
    hasLogo,
    followers: p.follower_count,
    createdAt: p.created_at,
    decidedAt: p.decided_at,
  };
}

const hasLogoOf = async (c: C, slug: string): Promise<boolean> =>
  !!(await c.env.DB.prepare("SELECT 1 AS x FROM partners WHERE slug = ?1 AND logo IS NOT NULL")
    .bind(slug)
    .first());

// ---------- apply and mine ----------

doc("post", "/partners", "Apply to become a partner (pending until an admin approves)", {
  body: zApplyPartner,
  auth: true,
});
partnerRoutes.post("/partners", requireSession, jsonBody(zApplyPartner), async (c) => {
  const wallet = me(c);
  const body = c.req.valid("json");
  await rateLimit(c.env, `partners:apply:ip:${ip(c)}`, PARTNER_LIMITS.appliesPerIpPerDay, 86_400);
  await rateLimit(c.env, `partners:apply:${wallet}`, 3, 86_400);
  await verifyTurnstile(c.env, {
    token: body.turnstileToken,
    ip: ip(c),
    hostname: new URL(c.req.url).hostname,
    action: "partner_apply",
  });
  let row: PartnerRow;
  try {
    row = await applyPartner(c.env, wallet, body);
  } catch (err) {
    // A refused application (bad name, taken slug) doesn't use up one of the 3 a day.
    await refundLimit(c.env, `partners:apply:${wallet}`);
    throw err;
  }
  return c.json({ partner: teamView(row, false) }, 201);
});

doc("get", "/partners/mine", "Partners you are on the team of, in any state", { auth: true });
partnerRoutes.get("/partners/mine", requireSession, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT ${PARTNER_COLUMNS.split(", ")
      .map((x) => `p.${x}`)
      .join(", ")}, m.role,
        (p.logo IS NOT NULL) AS has_logo
       FROM partner_members m JOIN partners p ON p.id = m.partner_id
      WHERE m.wallet = ?1 ORDER BY p.created_at DESC LIMIT 20`,
  )
    .bind(me(c))
    .all<PartnerRow & { role: string; has_logo: number }>();
  c.header("cache-control", "private, no-store");
  return c.json({
    partners: results.map((r) => ({ ...teamView(r, !!r.has_logo), role: r.role })),
  });
});

// ---------- the partner's dashboard ----------

doc(
  "get",
  "/partners/{slug}",
  "Partner dashboard: brand, team, campaigns, announcements, key scopes",
  {
    auth: true,
  },
);
partnerRoutes.get("/partners/:slug", requireSession, async (c) => {
  const p = await requireMember(c.env, slugOf(c), me(c));
  const roles = await c.env.DB.prepare(
    "SELECT wallet, role FROM partner_members WHERE partner_id = ?1",
  )
    .bind(p.id)
    .all<{ wallet: string; role: string }>();
  const cards = await getProfileCards(
    c.env,
    roles.results.map((r) => r.wallet),
    me(c),
  );
  const [campaigns, announcements, grants, logo] = await Promise.all([
    listCampaigns(c.env, p.id),
    listAnnouncements(c.env, p.id),
    listGrants(c.env, p.id),
    hasLogoOf(c, p.slug),
  ]);
  c.header("cache-control", "private, no-store");
  return c.json({
    partner: teamView(p, logo),
    // People as cards only: a hidden wallet is null, and the keys of the Map never leave here.
    team: roles.results.map((r) => ({
      role: r.role,
      you: r.wallet === me(c),
      card: cards.get(r.wallet) ?? null,
    })),
    campaigns: campaigns.map((x) => ({
      id: x.id,
      title: x.title,
      theme: x.theme,
      status: x.status,
      pool: x.pool,
      startsAt: x.starts_at,
      endsAt: x.ends_at,
      fundingPlan: x.funding_plan,
      adminNote: x.admin_note,
      rewards: parseRewards(x.rewards),
    })),
    announcements,
    keys: { available: PARTNER_SCOPES, grants },
    limits: {
      openCampaigns: PARTNER_LIMITS.openCampaigns,
      logoMaxBytes: PARTNER_LIMITS.logoMaxBytes,
      announcementMax: PARTNER_LIMITS.announcementMax,
    },
  });
});

doc("put", "/partners/{slug}/brand", "Edit the brand text, accent and links", {
  body: zUpdateBrand,
  auth: true,
});
partnerRoutes.put("/partners/:slug/brand", requireSession, jsonBody(zUpdateBrand), async (c) => {
  const p = await requireMember(c.env, slugOf(c), me(c));
  await rateLimit(c.env, `partners:brand:${p.id}`, 20, 3600);
  const row = await updateBrand(c.env, p, me(c), c.req.valid("json"));
  return c.json({ partner: teamView(row, await hasLogoOf(c, row.slug)) });
});

// The logo is sent raw (PNG or WebP). index.ts lets this one path past the 16 KB body cap; the
// cap here is 32 KB, and the bytes (not the header) decide the type.
doc("put", "/partners/{slug}/logo", "Upload the logo (PNG or WebP, at most 32 KB, one an hour)", {
  auth: true,
});
/** Reads a body but stops (and refuses) once it passes `max` bytes, so a chunked upload with no
 *  content-length can't make the Worker buffer an oversize body. */
async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  max: number,
): Promise<Uint8Array> {
  const tooBig = () =>
    new ApiException("bad_request", "The logo must be a PNG or WebP of at most 32 KB.", {
      field: "logo",
    });
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) {
      await reader.cancel().catch(() => undefined);
      throw tooBig();
    }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

partnerRoutes.put("/partners/:slug/logo", requireSession, async (c) => {
  const p = await requireMember(c.env, slugOf(c), me(c));
  const declared = Number(c.req.header("content-length") ?? 0);
  if (declared > PARTNER_LIMITS.logoMaxBytes) {
    throw new ApiException("bad_request", "The logo must be a PNG or WebP of at most 32 KB.", {
      field: "logo",
    });
  }
  const buf = await readCapped(c.req.raw.body, PARTNER_LIMITS.logoMaxBytes);
  const type = await setLogo(c.env, p, me(c), buf);
  return c.json({ logo: { type, bytes: buf.length } });
});

doc("post", "/partners/{slug}/members", "Owner adds an editor to the team", {
  body: zAddMember,
  auth: true,
});
partnerRoutes.post("/partners/:slug/members", requireSession, jsonBody(zAddMember), async (c) => {
  const p = await requireMember(c.env, slugOf(c), me(c), "owner");
  const { wallet } = c.req.valid("json");
  if (!isAddress(wallet)) throw new ApiException("bad_request", "Not a Solana address");
  await addEditor(c.env, p, me(c), wallet);
  return c.json({ ok: true }, 201);
});

// ---------- campaigns ----------

doc("post", "/partners/{slug}/campaigns", "Request a sponsored vault (an admin makes it)", {
  body: zCampaignRequest,
  auth: true,
});
partnerRoutes.post(
  "/partners/:slug/campaigns",
  requireSession,
  jsonBody(zCampaignRequest),
  async (c) => {
    const p = await requireMember(c.env, slugOf(c), me(c));
    await rateLimit(c.env, `partners:campaign:${p.id}`, 10, 86_400);
    const row = await requestCampaign(c.env, p, me(c), c.req.valid("json"));
    return c.json({ campaign: { id: row.id, status: row.status } }, 201);
  },
);

partnerRoutes.post("/partners/:slug/campaigns/:id/cancel", requireSession, async (c) => {
  const p = await requireMember(c.env, slugOf(c), me(c));
  await cancelCampaign(c.env, p, me(c), c.req.param("id"));
  return c.json({ ok: true });
});

doc(
  "put",
  "/partners/{slug}/campaigns/{id}/rewards",
  "Configure XP and a badge for playing and winning",
  {
    body: zRewardConfig,
    auth: true,
  },
);
partnerRoutes.put(
  "/partners/:slug/campaigns/:id/rewards",
  requireSession,
  jsonBody(zRewardConfig),
  async (c) => {
    const p = await requireMember(c.env, slugOf(c), me(c));
    await setRewards(c.env, p, me(c), c.req.param("id"), c.req.valid("json"));
    return c.json({ ok: true });
  },
);

doc(
  "get",
  "/partners/{slug}/campaigns/{id}/analytics",
  "Counts for a campaign (cells under 5 players hidden)",
  {
    auth: true,
  },
);
partnerRoutes.get("/partners/:slug/campaigns/:id/analytics", requireSession, async (c) => {
  const p = await requireMember(c.env, slugOf(c), me(c));
  const camp = await campaignById(c.env, p.id, c.req.param("id"));
  if (!camp) throw new ApiException("not_found", "Not available");
  const [analytics, funding] = await Promise.all([
    campaignAnalytics(c.env, p, camp.id),
    fundingProof(c.env, p, camp),
  ]);
  // Every credited funder is a wallet on the partner's own team, so rows carry the signature and
  // explorer link (the proof) and no wallet at all.
  c.header("cache-control", "private, max-age=60");
  return c.json({
    ...analytics,
    funding: {
      total: funding.total,
      rows: funding.rows.map((r) => ({
        signature: r.signature,
        amount: r.amount,
        at: r.at,
        url: r.url,
      })),
    },
  });
});

// ---------- announcements ----------

doc(
  "post",
  "/partners/{slug}/announcements",
  "Write an announcement (an admin approves it first)",
  {
    body: zAnnouncementBody,
    auth: true,
  },
);
partnerRoutes.post(
  "/partners/:slug/announcements",
  requireSession,
  jsonBody(zAnnouncementBody),
  async (c) => {
    const p = await requireMember(c.env, slugOf(c), me(c));
    const row = await createAnnouncement(c.env, p, me(c), c.req.valid("json"));
    return c.json({ announcement: { id: row.id, status: row.status } }, 201);
  },
);

// ---------- the public page ----------

doc("get", "/p/{slug}", "The public, branded partner page (approved partners only)");
partnerRoutes.get("/p/:slug", async (c) => {
  const p = await partnerBySlug(c.env, slugOf(c));
  if (p?.status !== "approved") throw new ApiException("not_found", "Not available");
  const now = nowSecs();
  const [campaigns, hasLogo, camp] = await Promise.all([
    publicCampaigns(c.env, p),
    hasLogoOf(c, p.slug),
    campaignForViews(c.env, p.id, now),
  ]);
  const embed = c.req.query("embed") === "1";
  bump(c.env, c.executionCtx, p.id, embed ? "embed_views" : "views", camp);
  const view = publicView(p, hasLogo, campaigns);
  c.header("cache-control", "public, max-age=60");
  return c.json({ partner: view });
});

doc("get", "/p/{slug}/logo", "The partner logo (PNG or WebP, served with nosniff)");
partnerRoutes.get("/p/:slug/logo", async (c) => {
  const logo = await readLogo(c.env, slugOf(c));
  if (!logo) throw new ApiException("not_found", "Not available");
  return new Response(logo.bytes.slice().buffer as ArrayBuffer, {
    headers: {
      "content-type": logo.type,
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      "cross-origin-resource-policy": "same-origin",
      "cache-control": "public, max-age=300",
    },
  });
});

// A click on one of the partner's own links, counted, then sent on. Only the link's index is
// taken from the URL, so this can never redirect to a place the partner didn't list.
partnerRoutes.get("/p/:slug/go", async (c) => {
  const p = await partnerBySlug(c.env, slugOf(c));
  if (p?.status !== "approved") throw new ApiException("not_found", "Not available");
  const i = Number(c.req.query("i"));
  const target = Number.isInteger(i) && i >= 0 ? parseLinks(p.links)[i] : undefined;
  if (!target) throw new ApiException("not_found", "Not available");
  bump(c.env, c.executionCtx, p.id, "link_clicks", await campaignForViews(c.env, p.id, nowSecs()));
  return new Response(null, {
    status: 302,
    headers: { location: target, "referrer-policy": "no-referrer", "cache-control": "no-store" },
  });
});

doc("post", "/p/{slug}/follow", "Follow a partner to get its approved announcements", {
  auth: true,
});
partnerRoutes.post("/p/:slug/follow", requireSession, async (c) => {
  const p = await partnerBySlug(c.env, slugOf(c));
  if (p?.status !== "approved") throw new ApiException("not_found", "Not available");
  await rateLimit(c.env, `partners:follow:${me(c)}`, 30, 3600);
  const now = nowSecs();
  const [ins] = await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT OR IGNORE INTO partner_follows (partner_id, wallet, created_at) VALUES (?1, ?2, ?3)",
    ).bind(p.id, me(c), now),
  ]);
  if (ins?.meta.changes) {
    await c.env.DB.prepare("UPDATE partners SET follower_count = follower_count + 1 WHERE id = ?1")
      .bind(p.id)
      .run();
  }
  return c.json({ following: true });
});
partnerRoutes.delete("/p/:slug/follow", requireSession, async (c) => {
  const p = await partnerBySlug(c.env, slugOf(c));
  if (p?.status !== "approved") throw new ApiException("not_found", "Not available");
  const r = await c.env.DB.prepare(
    "DELETE FROM partner_follows WHERE partner_id = ?1 AND wallet = ?2",
  )
    .bind(p.id, me(c))
    .run();
  if (r.meta.changes) {
    await c.env.DB.prepare(
      "UPDATE partners SET follower_count = MAX(0, follower_count - 1) WHERE id = ?1",
    )
      .bind(p.id)
      .run();
  }
  return c.json({ following: false });
});
partnerRoutes.get("/p/:slug/follow", async (c) => {
  const viewer = await viewerOf(c);
  const p = await partnerBySlug(c.env, slugOf(c));
  if (p?.status !== "approved") throw new ApiException("not_found", "Not available");
  if (!viewer) return c.json({ following: false });
  const r = await c.env.DB.prepare(
    "SELECT 1 AS x FROM partner_follows WHERE partner_id = ?1 AND wallet = ?2",
  )
    .bind(p.id, viewer)
    .first();
  c.header("cache-control", "private, no-store");
  return c.json({ following: !!r });
});

// ---------- admin ----------

partnerRoutes.use("/admin/partners", requireSession, requireAdmin);
partnerRoutes.use("/admin/partners/*", requireSession, requireAdmin);

const zStatusQuery = z.object({
  status: z.enum(["pending", "approved", "suspended"]).default("pending"),
});
partnerRoutes.get("/admin/partners", async (c) => {
  const { status } = zStatusQuery.parse({ status: c.req.query("status") ?? undefined });
  const { results } = await c.env.DB.prepare(
    `SELECT ${PARTNER_COLUMNS}, (logo IS NOT NULL) AS has_logo FROM partners WHERE status = ?1
      ORDER BY created_at LIMIT 50`,
  )
    .bind(status)
    .all<PartnerRow & { has_logo: number }>();
  const cards = await getProfileCards(
    c.env,
    results.map((r) => r.owner),
    me(c),
  );
  c.header("cache-control", "private, no-store");
  return c.json({
    partners: results.map((r) => ({
      ...teamView(r, !!r.has_logo),
      note: r.note,
      applicant: cards.get(r.owner) ?? null,
    })),
  });
});

partnerRoutes.post(
  "/admin/partners/campaigns/:id/decision",
  jsonBody(zAdminCampaignDecision),
  async (c) => {
    const b = c.req.valid("json");
    if (b.pool && !isAddress(b.pool)) throw new ApiException("bad_request", "Not a pool address");
    const row = await adminDecideCampaign(c.env, me(c), c.req.param("id"), b.decision, {
      pool: b.pool,
      note: b.note,
    });
    return c.json({ campaign: { id: row.id, status: row.status, pool: row.pool } });
  },
);
partnerRoutes.get("/admin/partners/campaigns", async (c) => {
  const status = (c.req.query("status") ?? "requested") as CampaignStatus;
  return c.json({ campaigns: await adminCampaignQueue(c.env, status) });
});

partnerRoutes.get("/admin/partners/announcements", async (c) =>
  c.json({ announcements: await adminAnnouncementQueue(c.env) }),
);
partnerRoutes.post(
  "/admin/partners/announcements/:id/decision",
  jsonBody(zAdminAnnouncementDecision),
  async (c) => {
    const b = c.req.valid("json");
    await decideAnnouncement(c.env, me(c), c.req.param("id"), b.decision, b.note);
    return c.json({ ok: true });
  },
);

partnerRoutes.post("/admin/partners/:slug/decision", jsonBody(zAdminDecision), async (c) => {
  const p = await partnerBySlug(c.env, slugOf(c));
  if (!p) throw new ApiException("not_found", "No such partner");
  const b = c.req.valid("json");
  const row = await decide(c.env, p, me(c), b.decision, b.note);
  return c.json({ partner: teamView(row, await hasLogoOf(c, row.slug)) });
});

partnerRoutes.put("/admin/partners/:slug/keys", jsonBody(zKeyGrant), async (c) => {
  const p = await partnerBySlug(c.env, slugOf(c));
  if (!p) throw new ApiException("not_found", "No such partner");
  const b = c.req.valid("json");
  await grantScopes(c.env, p, me(c), b.keyId, b.scopes);
  return c.json({ ok: true });
});
