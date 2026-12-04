// Owned by workstream: vault-modes. Special vaults (roadmap 3.1).
//
//   GET  /modes[?tag=]                live and upcoming mode vaults (404 while FEATURE_MODES is off)
//   GET  /modes/status                every registry row's status, for the crank (always on, no flag)
//   GET  /modes/:id                   one mode vault by pool address
//   POST /admin/modes                 register a mode pool as a draft (ADMIN_WALLETS + session)
//   POST /admin/modes/:id/status      flip draft / live / ended (ADMIN_WALLETS + session)
//
// The registry is display data. It never changes a round or a payout: the program pays per pool,
// and the crank's opening schedule comes from deployments/devnet.json (ADR 0012).
import { MODE_STATUSES, modeConfigSchema } from "@safecrack/shared";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/session";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { MODE_POOLS, modesOn } from "../lib/game/deployment";
import { describeRoute } from "../lib/openapi";
import { jsonBody, queryParams } from "../lib/validate";
import { MAX_LIVE_POOLS, resetModesCache, snapshot, view, views } from "../modes/registry";

export const modes = new Hono<AppBindings>();

const POOL = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const nowSecs = () => Math.floor(Date.now() / 1000);

const ListQuery = z.object({
  tag: z
    .string()
    .regex(/^[a-z0-9_-]{1,40}$/)
    .optional()
    .meta({ description: "Only vaults with this community or tournament tag" }),
});

describeRoute({
  method: "get",
  path: "/api/v1/modes",
  summary: "Live and upcoming special vaults, with their next start or end time",
  tags: ["modes"],
  query: ListQuery,
});
modes.get("/modes", queryParams(ListQuery), async (c) => {
  c.header("cache-control", "public, max-age=30");
  if (!modesOn(c.env)) throw new ApiException("not_found", "Vault modes are off");
  const { tag } = c.req.valid("query");
  const now = nowSecs();
  const items = views(await snapshot(c.env), now);
  return c.json({ enabled: true, now, items: tag ? items.filter((v) => v.tag === tag) : items });
});

describeRoute({
  method: "get",
  path: "/api/v1/modes/status",
  summary: "Pool address and status of every registered mode pool (the crank reads this; no flag)",
  tags: ["modes"],
});
modes.get("/modes/status", async (c) => {
  c.header("cache-control", "public, max-age=30");
  // Two columns of a tiny table, whatever FEATURE_MODES says: the crank must hear "ended" either way.
  const { results } = await c.env.DB.prepare(
    `SELECT pool, status FROM vault_modes ORDER BY created_at, pool LIMIT 200`,
  ).all<{ pool: string; status: string }>();
  return c.json({ items: results });
});

describeRoute({
  method: "get",
  path: "/api/v1/modes/{id}",
  summary: "One special vault by its pool address",
  tags: ["modes"],
});
modes.get("/modes/:id", async (c) => {
  const id = c.req.param("id");
  if (!modesOn(c.env) || !POOL.test(id)) throw new ApiException("not_found", "No such vault mode");
  const snap = await snapshot(c.env);
  const row = snap.rows.find((r) => r.pool === id && r.status !== "draft");
  const v = row && view(snap, row, nowSecs());
  if (!v) throw new ApiException("not_found", "No such vault mode");
  c.header("cache-control", "public, max-age=30");
  return c.json(v);
});

/** Session wallet must be in ADMIN_WALLETS (comma or space separated). */
const requireAdmin: MiddlewareHandler<AppBindings> = async (c, next) => {
  const admins = new Set((c.env.ADMIN_WALLETS ?? "").split(/[\s,]+/).filter(Boolean));
  const wallet = c.get("wallet");
  if (!wallet || !admins.has(wallet)) throw new ApiException("forbidden", "Admins only");
  await next();
};

const CreateBody = modeConfigSchema;

describeRoute({
  method: "post",
  path: "/api/v1/admin/modes",
  summary: "Register a mode pool (as a draft). One mode per pool: a second create is rejected.",
  tags: ["modes", "admin"],
  body: CreateBody,
  auth: true,
});
modes.post("/admin/modes", requireSession, requireAdmin, jsonBody(CreateBody), async (c) => {
  const m = c.req.valid("json");
  const now = nowSecs();
  const res = await c.env.DB.prepare(
    `INSERT INTO vault_modes (pool, mode, title, theme, schedule, starts_at, ends_at, owner, tag,
       sponsor_wallet, sponsor_name, sponsor_url, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)
     ON CONFLICT(pool) DO NOTHING RETURNING pool`,
  )
    .bind(
      m.pool,
      m.mode,
      m.title,
      JSON.stringify(m.theme),
      JSON.stringify(m.schedule),
      m.startsAt,
      m.endsAt,
      m.owner,
      m.tag,
      m.sponsor?.wallet ?? null,
      m.sponsor?.name ?? null,
      m.sponsor?.url ?? null,
      now,
      now,
    )
    .all();
  if (!res.results.length) throw new ApiException("conflict", "This pool already has a mode");
  resetModesCache();
  return c.json({ pool: m.pool, status: "draft" }, 201);
});

const StatusBody = z.object({ status: z.enum(MODE_STATUSES) }).strict();

describeRoute({
  method: "post",
  path: "/api/v1/admin/modes/{id}/status",
  summary: `Set a mode pool to draft, live or ended (at most ${MAX_LIVE_POOLS} live at once)`,
  tags: ["modes", "admin"],
  body: StatusBody,
  auth: true,
});
modes.post(
  "/admin/modes/:id/status",
  requireSession,
  requireAdmin,
  jsonBody(StatusBody),
  async (c) => {
    const pool = c.req.param("id");
    const { status } = c.req.valid("json");
    const db = c.env.DB;
    const now = nowSecs();
    // The crank and the game API follow deployments/devnet.json, so a pool can only go live here
    // when that file lists it live too (ADR 0012 D): one list, two views of it.
    if (status === "live" && !MODE_POOLS.some((p) => p.address === pool)) {
      throw new ApiException("conflict", "deployments/devnet.json does not list this pool as live");
    }
    // One statement, so two racing flips can't both pass a count taken before either wrote.
    const res = await (status === "live"
      ? db
          .prepare(
            `UPDATE vault_modes SET status = 'live', updated_at = ?1 WHERE pool = ?2
               AND (SELECT COUNT(*) FROM vault_modes WHERE status = 'live' AND pool != ?2) < ?3
               AND EXISTS (SELECT 1 FROM pools WHERE address = ?2)
             RETURNING pool`,
          )
          .bind(now, pool, MAX_LIVE_POOLS)
      : db
          .prepare(
            `UPDATE vault_modes SET status = ?1, updated_at = ?2 WHERE pool = ?3 RETURNING pool`,
          )
          .bind(status, now, pool)
    ).all();
    if (!res.results.length) {
      // Nothing changed: say why.
      const row = await db
        .prepare(`SELECT status FROM vault_modes WHERE pool = ?`)
        .bind(pool)
        .first();
      if (!row) throw new ApiException("not_found", "No such vault mode");
      if (status === "live") {
        const seen = await db
          .prepare(`SELECT 1 AS ok FROM pools WHERE address = ?`)
          .bind(pool)
          .first();
        if (!seen) throw new ApiException("conflict", "The indexer has not seen this pool yet");
        throw new ApiException("conflict", `At most ${MAX_LIVE_POOLS} mode pools can be live`);
      }
      throw new ApiException("not_found", "No such vault mode");
    }
    resetModesCache();
    return c.json({ pool, status });
  },
);
