// Owned by workstream: security-compliance. Routes:
//   GET  /security/config             public: which switches the app should honour
//   GET  /legal/status                session, FEATURE_AGE_GATE: accepted version
//   POST /legal/accept                session, FEATURE_AGE_GATE: 18+ self-declaration + version
//   GET  /play-limits/me              session, FEATURE_PLAY_LIMITS
//   PUT  /play-limits/me              session, FEATURE_PLAY_LIMITS: lower now, raise after 24 h
//   POST /play-limits/cool-off        session, FEATURE_PLAY_LIMITS: cannot be ended early
//   POST /csp-report                  public beacon: counts violations per directive, nothing else
//   GET  /admin/abuse/holds           ADMIN_WALLETS, FEATURE_ABUSE_RULES
//   POST /admin/abuse/holds/:id       ADMIN_WALLETS, FEATURE_ABUSE_RULES: release or claw back
//   GET  /admin/abuse/risk/:wallet    ADMIN_WALLETS, FEATURE_ABUSE_RULES
// A feature that is off answers 404 "Not available" and does nothing.
import {
  LEGAL_VERSION,
  type LegalStatus,
  type SecurityConfig,
  zCoolOff,
  zLegalAccept,
  zPlayLimitsUpdate,
} from "@safecrack/shared/security";
import { Hono } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/session";
import { isAdminWallet } from "../communities/store";
import { nowSecs } from "../lib/db";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit, rateLimit, spendBudget } from "../lib/rate-limit";
import { jsonBody } from "../lib/validate";
import { riskOf } from "../security/abuse";
import { flagOn, utcDay } from "../security/flags";
import {
  applyUpdate,
  readRow,
  type LimitsRow,
  startCoolOff,
  stateFor,
  writeRow,
} from "../security/play-limits";

export const security = new Hono<AppBindings>();

const off = () => new ApiException("not_found", "Not available");
const me = (c: { get(k: "wallet"): string | undefined }) => c.get("wallet") as string;

describeRoute({
  method: "get",
  path: "/api/v1/security/config",
  summary: "Which security and compliance switches are on (public).",
  tags: ["security"],
});
security.get("/security/config", (c) => {
  const body: SecurityConfig = {
    ageGate: flagOn(c.env, "FEATURE_AGE_GATE"),
    playLimits: flagOn(c.env, "FEATURE_PLAY_LIMITS"),
    legalVersion: LEGAL_VERSION,
  };
  c.header("cache-control", "public, max-age=60");
  return c.json(body);
});

// ---------- legal acceptance ----------

async function legalStatus(env: AppBindings["Bindings"], wallet: string): Promise<LegalStatus> {
  const row = await env.DB.prepare(
    "SELECT accepted_at AS acceptedAt FROM legal_acceptances WHERE wallet = ?1 AND version = ?2",
  )
    .bind(wallet, LEGAL_VERSION)
    .first<{ acceptedAt: number }>();
  return {
    enabled: true,
    version: LEGAL_VERSION,
    accepted: Boolean(row),
    acceptedAt: row?.acceptedAt ?? null,
  };
}

describeRoute({
  method: "get",
  path: "/api/v1/legal/status",
  summary: "Has this wallet accepted the current Terms and Privacy Policy?",
  tags: ["security"],
  auth: true,
});
security.get("/legal/status", requireSession, async (c) => {
  if (!flagOn(c.env, "FEATURE_AGE_GATE")) throw off();
  return c.json(await legalStatus(c.env, me(c)));
});

describeRoute({
  method: "post",
  path: "/api/v1/legal/accept",
  summary: "Record the 18+ self-declaration and the current legal version (idempotent).",
  tags: ["security"],
  auth: true,
  body: zLegalAccept,
});
security.post("/legal/accept", requireSession, jsonBody(zLegalAccept), async (c) => {
  if (!flagOn(c.env, "FEATURE_AGE_GATE")) throw off();
  const { version } = c.req.valid("json");
  if (version !== LEGAL_VERSION) {
    throw new ApiException("conflict", "The terms changed, please read them again", {
      version: LEGAL_VERSION,
    });
  }
  await rateLimit(c.env, `legal:${me(c)}`, 20, 3600);
  await c.env.DB.prepare(
    "INSERT OR IGNORE INTO legal_acceptances (wallet, version, accepted_at) VALUES (?1, ?2, ?3)",
  )
    .bind(me(c), LEGAL_VERSION, nowSecs())
    .run();
  return c.json(await legalStatus(c.env, me(c)));
});

// ---------- play limits ----------

const playLimitsOn = (c: { env: AppBindings["Bindings"] }) => {
  if (!flagOn(c.env, "FEATURE_PLAY_LIMITS")) throw off();
};

describeRoute({
  method: "get",
  path: "/api/v1/play-limits/me",
  summary: "Your daily ticket limit, session reminder and cool-off.",
  tags: ["security"],
  auth: true,
});
security.get("/play-limits/me", requireSession, async (c) => {
  playLimitsOn(c);
  return c.json(await stateFor(c.env, me(c), nowSecs()));
});

describeRoute({
  method: "put",
  path: "/api/v1/play-limits/me",
  summary: "Change your limits. Lowering applies now; raising or removing waits 24 hours.",
  tags: ["security"],
  auth: true,
  body: zPlayLimitsUpdate,
});
security.put("/play-limits/me", requireSession, jsonBody(zPlayLimitsUpdate), async (c) => {
  playLimitsOn(c);
  await rateLimit(c.env, `limits:${me(c)}`, 30, 3600);
  const now = nowSecs();
  const row = applyUpdate(await readRow(c.env, me(c), now), c.req.valid("json"), now);
  await writeRow(c.env, me(c), row, now);
  return c.json(await stateFor(c.env, me(c), now));
});

describeRoute({
  method: "post",
  path: "/api/v1/play-limits/cool-off",
  summary: "Take a break for 24 hours, 7 days or 30 days. It can't be ended early.",
  tags: ["security"],
  auth: true,
  body: zCoolOff,
});
security.post("/play-limits/cool-off", requireSession, jsonBody(zCoolOff), async (c) => {
  playLimitsOn(c);
  await rateLimit(c.env, `limits:${me(c)}`, 30, 3600);
  const now = nowSecs();
  const row: LimitsRow = startCoolOff(
    await readRow(c.env, me(c), now),
    c.req.valid("json").hours,
    now,
  );
  await writeRow(c.env, me(c), row, now);
  return c.json(await stateFor(c.env, me(c), now));
});

// ---------- CSP reports ----------

/** The directive name from either report format, or null. Letters and dashes only, 40 at most. */
export function directiveOf(body: unknown): string | null {
  const first = Array.isArray(body) ? body[0] : body;
  const rec = (first ?? {}) as Record<string, unknown>;
  const inner = (rec["csp-report"] ?? rec.body ?? {}) as Record<string, unknown>;
  const raw =
    inner["effective-directive"] ?? inner.effectiveDirective ?? inner["violated-directive"];
  if (typeof raw !== "string") return null;
  const name = raw.split(/\s/)[0] ?? "";
  return /^[a-z-]{1,40}$/.test(name) ? name : null;
}

describeRoute({
  method: "post",
  path: "/api/v1/csp-report",
  summary: "Browser CSP violation beacon. Counts per directive; stores nothing else.",
  tags: ["security"],
});
security.post("/csp-report", async (c) => {
  // Cheap per-isolate limit first (no Durable Object hit), then a global daily cap that answers
  // 204 when spent: a broken page must never turn this endpoint into a cost.
  try {
    localLimit(`csp:${c.req.header("cf-connecting-ip") ?? "local"}`, 20, 60);
    await spendBudget(c.env, "csp-report", 2000);
  } catch {
    return c.body(null, 204);
  }
  let body: unknown = null;
  try {
    body = JSON.parse(await c.req.text());
  } catch {
    body = null;
  }
  const directive = directiveOf(body);
  if (directive) {
    await c.env.DB.prepare(
      `INSERT INTO csp_counts (day, directive, count) VALUES (?1, ?2, 1)
       ON CONFLICT (day, directive) DO UPDATE SET count = count + 1`,
    )
      .bind(utcDay(nowSecs()), directive)
      .run();
  }
  return c.body(null, 204);
});

// ---------- abuse holds (admins) ----------

const adminOnly = async (c: {
  env: AppBindings["Bindings"];
  get(k: "wallet"): string | undefined;
}) => {
  if (!flagOn(c.env, "FEATURE_ABUSE_RULES")) throw off();
  if (!isAdminWallet(c.env, c.get("wallet"))) throw new ApiException("forbidden", "Admins only");
};

describeRoute({
  method: "get",
  path: "/api/v1/admin/abuse/holds",
  summary: "Held rewards waiting for a person (ADMIN_WALLETS only).",
  tags: ["security"],
  auth: true,
});
security.get("/admin/abuse/holds", requireSession, async (c) => {
  await adminOnly(c);
  const status =
    c.req.query("status") === "released"
      ? "released"
      : c.req.query("status") === "clawback"
        ? "clawback"
        : "held";
  const { results } = await c.env.DB.prepare(
    `SELECT id, wallet, kind, ref, reason, status, created_at AS createdAt, release_at AS releaseAt
       FROM abuse_holds WHERE status = ?1 ORDER BY created_at DESC LIMIT 100`,
  )
    .bind(status)
    .all();
  return c.json({ items: results ?? [] });
});

const zDecision = z.object({ status: z.enum(["released", "clawback"]) });

describeRoute({
  method: "post",
  path: "/api/v1/admin/abuse/holds/{id}",
  summary: "Release a held reward, or claw it back (ADMIN_WALLETS only).",
  tags: ["security"],
  auth: true,
  body: zDecision,
});
security.post("/admin/abuse/holds/:id", requireSession, jsonBody(zDecision), async (c) => {
  await adminOnly(c);
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) throw new ApiException("bad_request", "Bad id");
  await rateLimit(c.env, `admin:abuse:${me(c)}`, 120, 3600);
  const r = await c.env.DB.prepare(
    `UPDATE abuse_holds SET status = ?1, reviewed_by = ?2, reviewed_at = ?3
      WHERE id = ?4 AND status = 'held'`,
  )
    .bind(c.req.valid("json").status, me(c), nowSecs(), id)
    .run();
  if (!r.meta.changes) throw new ApiException("not_found", "No such held reward");
  return c.json({ id, status: c.req.valid("json").status });
});

describeRoute({
  method: "get",
  path: "/api/v1/admin/abuse/risk/{wallet}",
  summary: "A wallet's current abuse score and the signals behind it (ADMIN_WALLETS only).",
  tags: ["security"],
  auth: true,
});
security.get("/admin/abuse/risk/:wallet", requireSession, async (c) => {
  await adminOnly(c);
  return c.json(await riskOf(c.env, c.req.param("wallet")));
});
