// Owned by workstream: moderation. Appeals (F5.8.12) and the mod log (F5.8.11).
// One appeal per sanction, decided by a different moderator than the one who acted.
// "reversed" lifts the sanction and restores removed content through its adapter.
import { APPEAL_WINDOW_DAYS, type AppealBody } from "@safecrack/shared/safety";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { rateLimit } from "../lib/rate-limit";
import { getSanction, liftSanction, logStatement, requirePermission } from "./actions";
import { notify } from "../notifications/notify";
import { decodeCursor, encodeCursor, validIdCursor } from "./reports";

export const APPEALS_PER_DAY = 5;
/** An action can be appealed this long after it happened (the removed text is kept as long). */
export const APPEAL_WINDOW_SECS = APPEAL_WINDOW_DAYS * 86_400;
export const LOG_PAGE = 50;

const nowSecs = () => Math.floor(Date.now() / 1000);

const PERMISSION_FOR = {
  remove: "remove_content",
  warn: "warn",
  mute: "mute",
  ban: "ban",
} as const;

export async function createAppeal(env: Env, wallet: string, body: AppealBody): Promise<number> {
  const s = await getSanction(env, body.sanctionId);
  // Someone else's sanction answers like a missing one.
  if (!s || s.wallet !== wallet) throw new ApiException("not_found", "No such action");
  if (s.lifted_at) throw new ApiException("conflict", "This was already lifted");
  if (nowSecs() - s.created_at > APPEAL_WINDOW_SECS) {
    throw new ApiException(
      "conflict",
      `You can appeal for ${APPEAL_WINDOW_DAYS} days. That time has passed.`,
    );
  }
  await rateLimit(env, `appeals:${wallet}`, APPEALS_PER_DAY, 86_400);
  const row = await env.DB.prepare(
    `INSERT INTO appeals (sanction_id, wallet, scope, text, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (sanction_id) DO NOTHING RETURNING id`,
  )
    .bind(s.id, wallet, s.scope, body.text, nowSecs())
    .first<{ id: number }>();
  if (!row) throw new ApiException("conflict", "You already appealed this");
  return row.id;
}

export interface AppealView {
  id: number;
  sanctionId: number;
  wallet: string;
  scope: string;
  text: string;
  status: string;
  createdAt: number;
  reviewedAt: number | null;
  sanction: {
    kind: string;
    reason: string;
    issuedBy: string;
    createdAt: number;
    snapshot: unknown;
  };
}

interface AppealRow {
  id: number;
  sanction_id: number;
  wallet: string;
  scope: string;
  text: string;
  status: string;
  created_at: number;
  reviewed_at: number | null;
  kind: string;
  reason: string;
  issued_by: string;
  s_created_at: number;
  snapshot: string | null;
}

const SELECT_APPEAL = `SELECT a.id, a.sanction_id, a.wallet, a.scope, a.text, a.status, a.created_at, a.reviewed_at,
  s.kind, s.reason, s.issued_by, s.created_at AS s_created_at, s.snapshot
  FROM appeals a JOIN sanctions s ON s.id = a.sanction_id`;

const toView = (r: AppealRow): AppealView => ({
  id: r.id,
  sanctionId: r.sanction_id,
  wallet: r.wallet,
  scope: r.scope,
  text: r.text,
  status: r.status,
  createdAt: r.created_at,
  reviewedAt: r.reviewed_at,
  sanction: {
    kind: r.kind,
    reason: r.reason,
    issuedBy: r.issued_by,
    createdAt: r.s_created_at,
    snapshot: r.snapshot ? JSON.parse(r.snapshot) : null,
  },
});

/** Open appeals, oldest first, for a scope (null = every scope, global staff only). */
export async function listAppeals(
  env: Env,
  scope: string | null,
  status: "open" | "upheld" | "reversed",
  cursorRaw?: string,
): Promise<{ items: AppealView[]; next: string | null }> {
  const after = decodeCursor<{ id: number }>(cursorRaw, validIdCursor)?.id ?? 0;
  const stmt = scope
    ? env.DB.prepare(
        `${SELECT_APPEAL} WHERE a.status = ?1 AND a.scope = ?2 AND a.id > ?3 ORDER BY a.id LIMIT ?4`,
      ).bind(status, scope, after, LOG_PAGE + 1)
    : env.DB.prepare(
        `${SELECT_APPEAL} WHERE a.status = ?1 AND a.id > ?2 ORDER BY a.id LIMIT ?3`,
      ).bind(status, after, LOG_PAGE + 1);
  const { results } = await stmt.all<AppealRow>();
  const page = results.slice(0, LOG_PAGE);
  const last = page[page.length - 1];
  return {
    items: page.map(toView),
    next: results.length > LOG_PAGE && last ? encodeCursor({ id: last.id }) : null,
  };
}

/** What a player sees of their own appeal: never which moderator acted, or any moderator note. */
export interface PlayerAppealView {
  id: number;
  sanctionId: number;
  text: string;
  status: string;
  createdAt: number;
  reviewedAt: number | null;
  sanction: { kind: string; reason: string; createdAt: number };
}

/** The appeals a player filed (their own view on /settings/safety). */
export async function appealsOf(env: Env, wallet: string): Promise<PlayerAppealView[]> {
  const { results } = await env.DB.prepare(
    `${SELECT_APPEAL} WHERE a.wallet = ?1 ORDER BY a.id DESC LIMIT 50`,
  )
    .bind(wallet)
    .all<AppealRow>();
  return results.map((r) => ({
    id: r.id,
    sanctionId: r.sanction_id,
    text: r.text,
    status: r.status,
    createdAt: r.created_at,
    reviewedAt: r.reviewed_at,
    sanction: { kind: r.kind, reason: r.reason, createdAt: r.s_created_at },
  }));
}

export async function decideAppeal(
  env: Env,
  actor: string,
  appealId: number,
  outcome: "upheld" | "reversed",
  note?: string,
): Promise<void> {
  const appeal = await env.DB.prepare(`${SELECT_APPEAL} WHERE a.id = ?1`)
    .bind(appealId)
    .first<AppealRow>();
  if (!appeal) throw new ApiException("not_found", "No such appeal");
  await requirePermission(
    env,
    actor,
    appeal.scope,
    PERMISSION_FOR[appeal.kind as keyof typeof PERMISSION_FOR] ?? "ban",
  );
  if (appeal.issued_by === actor) {
    throw new ApiException("forbidden", "Another moderator has to review your own action");
  }
  if (appeal.wallet === actor)
    throw new ApiException("forbidden", "You can't review your own appeal");
  if (appeal.status !== "open")
    throw new ApiException("conflict", "This appeal was already decided");
  const now = nowSecs();
  // Claim the appeal (one moderator wins), act, then record the result. If acting fails the
  // claim is released and the appeal stays open, so it can be decided again.
  const claim = await env.DB.prepare(
    "UPDATE appeals SET reviewed_by = ?2, reviewed_at = ?3 WHERE id = ?1 AND status = 'open' AND reviewed_by IS NULL",
  )
    .bind(appealId, actor, now)
    .run();
  if (!claim.meta.changes) throw new ApiException("conflict", "This appeal was already decided");
  try {
    if (outcome === "reversed") {
      await liftSanction(env, {
        actor,
        sanctionId: appeal.sanction_id,
        reason: "appeal",
        action: "appeal_reversed",
        skipPermission: true,
      });
    } else {
      await logStatement(env, {
        actor,
        action: "appeal_upheld",
        targetKind: "appeal",
        targetId: String(appealId),
        targetWallet: appeal.wallet,
        scope: appeal.scope,
        reason: "appeal",
        note,
        sanctionId: appeal.sanction_id,
      }).run();
    }
    // Last step, inside the guard: a failure here releases the claim too. A retry is safe
    // because lifting an already lifted action does nothing.
    await env.DB.prepare("UPDATE appeals SET status = ?2 WHERE id = ?1")
      .bind(appealId, outcome)
      .run();
  } catch (err) {
    await env.DB.prepare(
      "UPDATE appeals SET reviewed_by = NULL, reviewed_at = NULL WHERE id = ?1 AND status = 'open'",
    )
      .bind(appealId)
      .run();
    throw err;
  }
  await notify(env, {
    kind: "appeal_result",
    to: appeal.wallet,
    ref: { type: "appeal", id: String(appealId) },
    dedupeKey: `appeal:${appealId}`,
    data: {
      text:
        outcome === "reversed"
          ? "A second moderator reversed the action. Anything removed is back."
          : "A second moderator looked again and kept the action.",
      url: "/settings/safety",
    },
  });
}

export interface LogEntry {
  id: number;
  actor: string;
  action: string;
  targetKind: string;
  targetId: string;
  targetWallet: string | null;
  scope: string;
  reason: string;
  note: string | null;
  sanctionId: number | null;
  undoOf: number | null;
  createdAt: number;
}

/** Newest first. `scope` null = every scope (global staff). */
export async function listModLog(
  env: Env,
  scope: string | null,
  cursorRaw?: string,
): Promise<{ items: LogEntry[]; next: string | null }> {
  const before =
    decodeCursor<{ id: number }>(cursorRaw, validIdCursor)?.id ?? Number.MAX_SAFE_INTEGER;
  const cols = `id, actor, action, target_kind AS targetKind, target_id AS targetId, target_wallet AS targetWallet,
    scope, reason, note, sanction_id AS sanctionId, undo_of AS undoOf, created_at AS createdAt`;
  const stmt = scope
    ? env.DB.prepare(
        `SELECT ${cols} FROM mod_log WHERE scope = ?1 AND id < ?2 ORDER BY id DESC LIMIT ?3`,
      ).bind(scope, before, LOG_PAGE + 1)
    : env.DB.prepare(`SELECT ${cols} FROM mod_log WHERE id < ?1 ORDER BY id DESC LIMIT ?2`).bind(
        before,
        LOG_PAGE + 1,
      );
  const { results } = await stmt.all<LogEntry>();
  const page = results.slice(0, LOG_PAGE);
  const last = page[page.length - 1];
  return {
    items: page,
    next: results.length > LOG_PAGE && last ? encodeCursor({ id: last.id }) : null,
  };
}
