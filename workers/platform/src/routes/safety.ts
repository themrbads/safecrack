// Owned by workstream: moderation.
//   POST   /blocks/:wallet        block someone (idempotent)
//   DELETE /blocks/:wallet        unblock (idempotent)
//   GET    /blocks                the people you blocked (chat filters public rooms with it)
//   GET    /safety/guidelines     current guidelines version and whether you accepted it
//   POST   /safety/guidelines     accept the current version {version}
//   POST   /reports               report a post, message, community or profile
//   GET    /me/safety             your active sanctions and appeals (for /settings/safety)
//   POST   /appeals               appeal a sanction (500 chars, one per sanction)
//   GET    /me/sessions           your sessions; DELETE /me/sessions/:id; POST /me/sessions/sign-out-all
//   GET    /me/data-export        your data as JSON pages of 200 rows (1 export a day)
//   GET    /admin/moderation/me|queue|log|appeals|flagged-reporters
//   POST   /admin/moderation/remove|sanctions|sanctions/:id/lift|undo/:logId|targets/:kind/:id/resolve|appeals/:id/decide
import {
  CONTENT_KINDS,
  type ContentKind,
  GUIDELINES_VERSION,
  type MuteDuration,
  permissionsFor,
  scopeKey,
  zAppealBody,
  zAppealDecision,
  zGuidelinesBody,
  zLiftBody,
  zRemoveBody,
  zReportBody,
  zResolveBody,
  zSanctionBody,
} from "@safecrack/shared/safety";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { getCookie } from "hono/cookie";
import { hashToken, requireSession, SESSION_COOKIE } from "../auth/session";
import { nowSecs } from "../lib/db";
import type { AppBindings, Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { rateLimit } from "../lib/rate-limit";
import { jsonBody, queryParams, zAddress } from "../lib/validate";
import { acceptGuidelines, hasAcceptedGuidelines } from "../safety/accounts";
import {
  issueSanction,
  liftSanction,
  logStatement,
  removeContent,
  requirePermissionHidden,
  undoAction,
} from "../safety/actions";
import { appealsOf, createAppeal, decideAppeal, listAppeals, listModLog } from "../safety/appeals";
import { exportPage } from "../safety/export";
import { forStaff } from "../safety/redact";
import { contentAdapter } from "../safety/registry";
import {
  createReport,
  flaggedReporters,
  listQueue,
  resolveTarget,
  viewableScope,
} from "../safety/reports";
import { clearSanctionCaches, globalRole } from "../safety/sanctions";
import { endAllSessions, endOneSession, listSessions } from "../safety/sessions";
import {
  addBlock,
  blockableWallet,
  countBlocks,
  hasBlocked,
  isBlockRef,
  listBlocks,
  MAX_BLOCKS,
  removeBlock,
  removeBlockByRef,
} from "../safety/blocks";

export const BLOCKS_PER_HOUR = 60;
/** 150 pages of 200 rows is far more than one person has; it only stops a loop. */
export const EXPORT_PAGES_PER_DAY = 150;

export const safety = new Hono<AppBindings>();

const walletParam = (raw: string) => {
  const r = zAddress.safeParse(raw);
  if (!r.success) throw new ApiException("bad_request", "Not a wallet address");
  return r.data;
};

const BlockResponse = z.object({ wallet: z.string(), blocked: z.boolean() });
const UnblockResponse = z.object({ wallet: z.string().nullable(), blocked: z.boolean() });
const BlocksResponse = z.object({
  blocks: z.array(
    z.object({ wallet: z.string().nullable(), ref: z.string(), createdAt: z.number() }),
  ),
});

describeRoute({
  method: "post",
  path: "/api/v1/blocks/{wallet}",
  summary: "Block a wallet. Removes follows both ways and hides each from the other.",
  tags: ["safety"],
  auth: true,
  response: BlockResponse,
});
safety.post("/blocks/:wallet", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  const target = walletParam(c.req.param("wallet"));
  if (target === me) throw new ApiException("bad_request", "You can't block yourself");
  await rateLimit(c.env, `blocks:${me}`, BLOCKS_PER_HOUR, 3600);
  if (!(await blockableWallet(c.env, target))) throw new ApiException("not_found", "Not available");
  const already = await hasBlocked(c.env, me, target);
  if (!already && (await countBlocks(c.env, me)) >= MAX_BLOCKS) {
    throw new ApiException("conflict", `You can block up to ${MAX_BLOCKS} wallets`);
  }
  await addBlock(c.env, me, target, nowSecs());
  return c.json({ wallet: target, blocked: true });
});

describeRoute({
  method: "delete",
  path: "/api/v1/blocks/{wallet}",
  summary: "Unblock an account by wallet or block reference. Follows are not restored.",
  tags: ["safety"],
  auth: true,
  response: UnblockResponse,
});
safety.delete("/blocks/:wallet", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  const value = c.req.param("wallet");
  const target = isBlockRef(value) ? null : walletParam(value);
  await rateLimit(c.env, `blocks:${me}`, BLOCKS_PER_HOUR, 3600);
  if (target === null) await removeBlockByRef(c.env, me, value);
  else {
    // Same answer for hidden and unknown wallets; a hidden player's block is removed by ref.
    if (!(await blockableWallet(c.env, target)))
      throw new ApiException("not_found", "Not available");
    await removeBlock(c.env, me, target);
  }
  return c.json({ wallet: target, blocked: false });
});

describeRoute({
  method: "get",
  path: "/api/v1/blocks",
  summary: "Accounts you blocked, newest first. Hidden wallets have an opaque block reference.",
  tags: ["safety"],
  auth: true,
  response: BlocksResponse,
});
safety.get("/blocks", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  c.header("cache-control", "private, no-store");
  return c.json({ blocks: await listBlocks(c.env, me, MAX_BLOCKS) });
});

const GuidelinesResponse = z.object({ version: z.number(), accepted: z.boolean() });

describeRoute({
  method: "get",
  path: "/api/v1/safety/guidelines",
  summary: "Current community guidelines version and whether you accepted it.",
  tags: ["safety"],
  auth: true,
  response: GuidelinesResponse,
});
safety.get("/safety/guidelines", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  return c.json({ version: GUIDELINES_VERSION, accepted: await hasAcceptedGuidelines(c.env, me) });
});

describeRoute({
  method: "post",
  path: "/api/v1/safety/guidelines",
  summary: "Accept the current community guidelines (once per version).",
  tags: ["safety"],
  auth: true,
  body: zGuidelinesBody,
  response: GuidelinesResponse,
});
safety.post("/safety/guidelines", requireSession, jsonBody(zGuidelinesBody), async (c) => {
  const me = c.get("wallet") as string;
  const { version } = c.req.valid("json");
  if (version !== GUIDELINES_VERSION) {
    throw new ApiException("conflict", "The guidelines changed, please read them again", {
      version: GUIDELINES_VERSION,
    });
  }
  await acceptGuidelines(c.env, me);
  return c.json({ version, accepted: true });
});

// ---------- reports and appeals (players) ----------

describeRoute({
  method: "post",
  path: "/api/v1/reports",
  summary: "Report a post, message, community or profile. The reported person is never told who.",
  tags: ["safety"],
  auth: true,
  body: zReportBody,
});
safety.post("/reports", requireSession, jsonBody(zReportBody), async (c) => {
  const me = c.get("wallet") as string;
  const r = await createReport(c.env, me, c.req.valid("json"));
  return c.json({ id: r.id, duplicate: r.duplicate }, r.duplicate ? 200 : 201);
});

describeRoute({
  method: "get",
  path: "/api/v1/me/safety",
  summary: "Your moderation actions (to appeal them) and your appeals.",
  tags: ["safety"],
  auth: true,
});
safety.get("/me/safety", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  c.header("cache-control", "private, no-store");
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.scope, s.kind, s.reason, s.created_at AS createdAt, s.expires_at AS expiresAt,
            s.lifted_at AS liftedAt, EXISTS (SELECT 1 FROM appeals a WHERE a.sanction_id = s.id) AS appealed
     FROM sanctions s WHERE s.wallet = ?1 ORDER BY s.id DESC LIMIT 50`,
  )
    .bind(me)
    .all();
  return c.json({ actions: results, appeals: await appealsOf(c.env, me) });
});

describeRoute({
  method: "post",
  path: "/api/v1/appeals",
  summary: "Appeal a moderation action against you (one per action, 500 characters).",
  tags: ["safety"],
  auth: true,
  body: zAppealBody,
});
safety.post("/appeals", requireSession, jsonBody(zAppealBody), async (c) => {
  const me = c.get("wallet") as string;
  const id = await createAppeal(c.env, me, c.req.valid("json"));
  return c.json({ id }, 201);
});

// ---------- account security and data export ----------

const currentSessionId = async (c: Context<AppBindings>) => {
  const token = getCookie(c, SESSION_COOKIE);
  return token ? hashToken(token) : null;
};

describeRoute({
  method: "get",
  path: "/api/v1/me/sessions",
  summary: "Where you are signed in.",
  tags: ["safety"],
  auth: true,
});
safety.get("/me/sessions", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  c.header("cache-control", "private, no-store");
  return c.json({ sessions: await listSessions(c.env, me, await currentSessionId(c)) });
});

describeRoute({
  method: "post",
  path: "/api/v1/me/sessions/sign-out-all",
  summary: "Sign out everywhere, this device included.",
  tags: ["safety"],
  auth: true,
});
safety.post("/me/sessions/sign-out-all", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  await rateLimit(c.env, `signout-all:${me}`, 10, 3600);
  const ended = await endAllSessions(c.env, me);
  return c.json({ ended });
});

describeRoute({
  method: "delete",
  path: "/api/v1/me/sessions/{id}",
  summary: "Sign out one session.",
  tags: ["safety"],
  auth: true,
});
safety.delete("/me/sessions/:id", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  const ended = await endOneSession(c.env, me, c.req.param("id"));
  return c.json({ ended });
});

const ExportQuery = z.object({ cursor: z.string().max(400).optional() });
describeRoute({
  method: "get",
  path: "/api/v1/me/data-export",
  summary: "Your own data as JSON, 200 rows a page. Start one export a day, then follow `next`.",
  tags: ["safety"],
  auth: true,
  query: ExportQuery,
});
safety.get("/me/data-export", requireSession, queryParams(ExportQuery), async (c) => {
  const me = c.get("wallet") as string;
  const { cursor } = c.req.valid("query");
  // Starting an export costs the daily hit. Every page, the first included, also counts against
  // a daily page budget, so a hand-made cursor can't skip the start limit and read without end.
  if (!cursor) await rateLimit(c.env, `export:${me}`, 1, 86_400, "You can export once a day");
  await rateLimit(
    c.env,
    `export-pages:${me}`,
    EXPORT_PAGES_PER_DAY,
    86_400,
    "Export limit reached for today",
  );
  c.header("cache-control", "private, no-store");
  return c.json(await exportPage(c.env, me, cursor ?? null));
});

// ---------- moderators ----------

const ScopeQuery = z.object({
  scope: z.string().max(80).optional(),
  status: z.enum(["open", "actioned", "dismissed", "upheld", "reversed"]).optional(),
  cursor: z.string().max(400).optional(),
});
const noStore = (c: { header: (k: string, v: string) => void }) =>
  c.header("cache-control", "private, no-store");

/** Author and scope of a reported thing: from the queue row, else from the content adapter. */
async function sanctionTarget(
  env: Env,
  kind: ContentKind,
  id: string,
): Promise<{ author: string; scope: string }> {
  const row = await env.DB.prepare(
    "SELECT author, scope FROM report_targets WHERE target_kind = ?1 AND target_id = ?2",
  )
    .bind(kind, id)
    .first<{ author: string | null; scope: string }>();
  if (row?.author) return { author: row.author, scope: row.scope };
  const info = await contentAdapter(kind)?.describe(env, id);
  if (!info) throw new ApiException("not_found", "That isn't available");
  return { author: info.author, scope: scopeKey(info.scope) };
}

const contentKind = (raw: string): ContentKind => {
  if (!(CONTENT_KINDS as readonly string[]).includes(raw)) {
    throw new ApiException("bad_request", "Unknown content kind");
  }
  return raw as ContentKind;
};

describeRoute({
  method: "get",
  path: "/api/v1/admin/moderation/me",
  summary: "Whether you are a site moderator, and what you may do.",
  tags: ["moderation"],
  auth: true,
});
safety.get("/admin/moderation/me", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  noStore(c);
  const role = await globalRole(c.env, me);
  return c.json({ role, permissions: permissionsFor(role) });
});

describeRoute({
  method: "get",
  path: "/api/v1/admin/moderation/queue",
  summary: "Reported things, grouped by target, heaviest then oldest first (40 a page).",
  tags: ["moderation"],
  auth: true,
  query: ScopeQuery,
});
safety.get("/admin/moderation/queue", requireSession, queryParams(ScopeQuery), async (c) => {
  const me = c.get("wallet") as string;
  const q = c.req.valid("query");
  const scope = await viewableScope(c.env, me, q.scope);
  const status = q.status === "actioned" || q.status === "dismissed" ? q.status : "open";
  noStore(c);
  return c.json(await forStaff(c.env, me, await listQueue(c.env, scope, status, q.cursor)));
});

describeRoute({
  method: "get",
  path: "/api/v1/admin/moderation/log",
  summary: "The moderation log, newest first. Community staff see only their own scope.",
  tags: ["moderation"],
  auth: true,
  query: ScopeQuery,
});
safety.get("/admin/moderation/log", requireSession, queryParams(ScopeQuery), async (c) => {
  const me = c.get("wallet") as string;
  const q = c.req.valid("query");
  const scope = await viewableScope(c.env, me, q.scope);
  noStore(c);
  return c.json(await forStaff(c.env, me, await listModLog(c.env, scope, q.cursor)));
});

describeRoute({
  method: "get",
  path: "/api/v1/admin/moderation/appeals",
  summary: "Appeals waiting for a second moderator.",
  tags: ["moderation"],
  auth: true,
  query: ScopeQuery,
});
safety.get("/admin/moderation/appeals", requireSession, queryParams(ScopeQuery), async (c) => {
  const me = c.get("wallet") as string;
  const q = c.req.valid("query");
  const scope = await viewableScope(c.env, me, q.scope);
  const status = q.status === "upheld" || q.status === "reversed" ? q.status : "open";
  noStore(c);
  return c.json(await forStaff(c.env, me, await listAppeals(c.env, scope, status, q.cursor)));
});

describeRoute({
  method: "get",
  path: "/api/v1/admin/moderation/flagged-reporters",
  summary: "Reporters whose reports are mostly dismissed (site staff only).",
  tags: ["moderation"],
  auth: true,
});
safety.get("/admin/moderation/flagged-reporters", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  if (!(await globalRole(c.env, me))) throw new ApiException("forbidden", "You can't see that");
  noStore(c);
  return c.json({ reporters: await flaggedReporters(c.env) });
});

describeRoute({
  method: "post",
  path: "/api/v1/admin/moderation/remove",
  summary: "Remove one post or message (a tombstone stays; the text is kept 30 days for appeals).",
  tags: ["moderation"],
  auth: true,
  body: zRemoveBody,
});
safety.post("/admin/moderation/remove", requireSession, jsonBody(zRemoveBody), async (c) => {
  const me = c.get("wallet") as string;
  const b = c.req.valid("json");
  const r = await removeContent(c.env, {
    actor: me,
    kind: b.targetKind,
    id: b.targetId,
    reason: b.reason,
    note: b.note,
  });
  return c.json(r);
});

describeRoute({
  method: "post",
  path: "/api/v1/admin/moderation/sanctions",
  summary: "Warn, mute (15m, 1h, 24h, 7d) or ban someone, in one scope or site-wide.",
  tags: ["moderation"],
  auth: true,
  body: zSanctionBody,
});
safety.post("/admin/moderation/sanctions", requireSession, jsonBody(zSanctionBody), async (c) => {
  const me = c.get("wallet") as string;
  const b = c.req.valid("json");
  // Community staff never see wallets, so they name the reported thing; its author and scope
  // come from the server. Only site staff may name a wallet and scope directly.
  let wallet: string;
  let scope: string;
  if (b.targetKind && b.targetId) {
    const t = await sanctionTarget(c.env, b.targetKind, b.targetId);
    wallet = t.author;
    scope = t.scope;
    // Someone who may not act here gets the same 404 as for a thing that doesn't exist.
    await requirePermissionHidden(c.env, me, scope, b.kind);
  } else {
    if (!(await globalRole(c.env, me)))
      throw new ApiException("forbidden", "Name the reported post, message or profile");
    wallet = walletParam(b.wallet as string);
    scope = b.scope as string;
  }
  const r = await issueSanction(c.env, {
    actor: me,
    wallet,
    scope,
    kind: b.kind,
    reason: b.reason,
    note: b.note,
    duration: b.duration as MuteDuration | undefined,
    banSecs: b.banDays ? b.banDays * 86_400 : undefined,
  });
  return c.json(r, 201);
});

describeRoute({
  method: "post",
  path: "/api/v1/admin/moderation/sanctions/{id}/lift",
  summary: "End a mute or ban early, or restore removed content.",
  tags: ["moderation"],
  auth: true,
  body: zLiftBody,
});
safety.post(
  "/admin/moderation/sanctions/:id/lift",
  requireSession,
  jsonBody(zLiftBody),
  async (c) => {
    const me = c.get("wallet") as string;
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id < 1) throw new ApiException("bad_request", "Bad id");
    await liftSanction(c.env, {
      actor: me,
      sanctionId: id,
      reason: c.req.valid("json").reason,
      action: "lift",
    });
    return c.json({ ok: true });
  },
);

describeRoute({
  method: "post",
  path: "/api/v1/admin/moderation/undo/{logId}",
  summary: "Undo your own action within 10 minutes.",
  tags: ["moderation"],
  auth: true,
});
safety.post("/admin/moderation/undo/:logId", requireSession, async (c) => {
  const me = c.get("wallet") as string;
  const id = Number(c.req.param("logId"));
  if (!Number.isInteger(id) || id < 1) throw new ApiException("bad_request", "Bad id");
  await undoAction(c.env, me, id);
  return c.json({ ok: true });
});

describeRoute({
  method: "post",
  path: "/api/v1/admin/moderation/targets/{kind}/{id}/resolve",
  summary:
    "Close a reported thing without removing it (dismissed), or because you acted otherwise.",
  tags: ["moderation"],
  auth: true,
  body: zResolveBody,
});
safety.post(
  "/admin/moderation/targets/:kind/:id/resolve",
  requireSession,
  jsonBody(zResolveBody),
  async (c) => {
    const me = c.get("wallet") as string;
    const b = c.req.valid("json");
    await resolveTarget(
      c.env,
      me,
      contentKind(c.req.param("kind")),
      c.req.param("id"),
      b.status,
      b.reason,
    );
    return c.json({ ok: true });
  },
);

describeRoute({
  method: "post",
  path: "/api/v1/admin/moderation/appeals/{id}/decide",
  summary: "Decide an appeal. It must be a different moderator than the one who acted.",
  tags: ["moderation"],
  auth: true,
  body: zAppealDecision,
});
safety.post(
  "/admin/moderation/appeals/:id/decide",
  requireSession,
  jsonBody(zAppealDecision),
  async (c) => {
    const me = c.get("wallet") as string;
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id < 1) throw new ApiException("bad_request", "Bad id");
    const b = c.req.valid("json");
    await decideAppeal(c.env, me, id, b.outcome, b.note);
    return c.json({ ok: true });
  },
);

const zModeratorBody = z.object({ role: z.enum(["mod", "admin"]) });

async function requireGlobalAdmin(c: Context<AppBindings>): Promise<string> {
  const me = c.get("wallet") as string;
  if ((await globalRole(c.env, me)) !== "global_admin") {
    throw new ApiException("forbidden", "Only a site admin can do that");
  }
  return me;
}

describeRoute({
  method: "put",
  path: "/api/v1/admin/moderation/moderators/{wallet}",
  summary: "Make a wallet a site moderator or admin (site admins only; logged).",
  tags: ["moderation"],
  auth: true,
  body: zModeratorBody,
});
safety.put(
  "/admin/moderation/moderators/:wallet",
  requireSession,
  jsonBody(zModeratorBody),
  async (c) => {
    const me = await requireGlobalAdmin(c);
    const wallet = walletParam(c.req.param("wallet"));
    const { role } = c.req.valid("json");
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO moderators (wallet, role, added_by, created_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (wallet) DO UPDATE SET role = excluded.role, added_by = excluded.added_by`,
      ).bind(wallet, role, me, nowSecs()),
      logStatement(c.env, {
        actor: me,
        action: "moderator_add",
        targetKind: "moderator",
        targetId: wallet,
        targetWallet: wallet,
        scope: "global",
        reason: "other",
        note: role,
      }),
    ]);
    clearSanctionCaches();
    return c.json({ wallet, role });
  },
);

describeRoute({
  method: "delete",
  path: "/api/v1/admin/moderation/moderators/{wallet}",
  summary:
    "Remove a site moderator (site admins only; logged). ADMIN_WALLETS can't be removed here.",
  tags: ["moderation"],
  auth: true,
});
safety.delete("/admin/moderation/moderators/:wallet", requireSession, async (c) => {
  const me = await requireGlobalAdmin(c);
  const wallet = walletParam(c.req.param("wallet"));
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM moderators WHERE wallet = ?1").bind(wallet),
    logStatement(c.env, {
      actor: me,
      action: "moderator_remove",
      targetKind: "moderator",
      targetId: wallet,
      targetWallet: wallet,
      scope: "global",
      reason: "other",
    }),
  ]);
  clearSanctionCaches();
  return c.json({ wallet, removed: true });
});
