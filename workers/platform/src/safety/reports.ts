// Owned by workstream: moderation. Reports (F5.8.08, F5.1.15, F17.7.05) and the moderator queue.
// A report costs 2 writes (the report and its queue row). Limits, weights and brigading:
// docs/adr/0013-safety-model.md, decision 4.
import {
  type ContentKind,
  GLOBAL_SCOPE,
  NOT_AVAILABLE,
  parseScopeKey,
  type ReportBody,
  scopeKey,
} from "@safecrack/shared/safety";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { rateLimit } from "../lib/rate-limit";
import { closeReportsStatements, logStatement, requirePermission } from "./actions";
import { contentAdapter } from "./registry";
import { globalRole } from "./sanctions";
import { canModerate } from "./index";

export const REPORTS_PER_DAY = 10;
export const REPORTS_PER_TARGET = 3;
export const BRIGADE_REPORTS = 5;
export const BRIGADE_WINDOW_SECS = 600;
export const QUEUE_PAGE = 50;
/** Reporters at or under this weight are flagged for admins. */
export const FLAG_MIN_DISMISSED = 5;

const nowSecs = () => Math.floor(Date.now() / 1000);

/** (actioned + 1) / (actioned + dismissed + 1), never below 0.1. */
export function reporterWeight(actioned: number, dismissed: number): number {
  return Math.max(0.1, Math.round(((actioned + 1) / (actioned + dismissed + 1)) * 100) / 100);
}

/** Many dismissed reports and fewer than 1 in 4 actioned. */
export function isBadFaithReporter(actioned: number, dismissed: number): boolean {
  return dismissed >= FLAG_MIN_DISMISSED && actioned * 4 < actioned + dismissed;
}

export interface CreatedReport {
  id: number;
  duplicate: boolean;
}

export async function createReport(
  env: Env,
  reporter: string,
  body: ReportBody,
): Promise<CreatedReport> {
  const adapter = contentAdapter(body.targetKind);
  if (!adapter) throw new ApiException("bad_request", "This can't be reported yet");

  const previous = await env.DB.prepare(
    `SELECT id, status FROM reports WHERE reporter = ?1 AND target_kind = ?2 AND target_id = ?3`,
  )
    .bind(reporter, body.targetKind, body.targetId)
    .all<{ id: number; status: string }>();
  const open = previous.results.find((r) => r.status === "open");
  if (open) return { id: open.id, duplicate: true };
  if (previous.results.length >= REPORTS_PER_TARGET) {
    throw new ApiException("conflict", "You've already reported this");
  }

  const info = await adapter.describe(env, body.targetId);
  if (!info) throw new ApiException("not_found", NOT_AVAILABLE);
  if (info.author === reporter)
    throw new ApiException("bad_request", "You can't report your own post");

  await rateLimit(
    env,
    `reports:${reporter}`,
    REPORTS_PER_DAY,
    86_400,
    "You've reached today's report limit",
  );

  const stats = await env.DB.prepare(
    "SELECT actioned, dismissed FROM reporter_stats WHERE wallet = ?1",
  )
    .bind(reporter)
    .first<{ actioned: number; dismissed: number }>();
  const weight = reporterWeight(stats?.actioned ?? 0, stats?.dismissed ?? 0);
  const now = nowSecs();
  const scope = scopeKey(info.scope);
  const snapshot = JSON.stringify({
    text: info.text,
    author: info.author,
    createdAt: info.createdAt,
    url: info.url,
  });

  const [inserted] = await env.DB.batch<{ id: number }>([
    env.DB.prepare(
      `INSERT INTO reports (reporter, target_kind, target_id, scope, reason, note, snapshot, weight, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) RETURNING id`,
    ).bind(
      reporter,
      body.targetKind,
      body.targetId,
      scope,
      body.reason,
      body.note ?? null,
      snapshot,
      weight,
      now,
    ),
    env.DB.prepare(
      `INSERT INTO report_targets (target_kind, target_id, scope, author, status, open_reports, weight, snapshot, first_at, last_at)
       VALUES (?1, ?2, ?3, ?4, 'open', 1, ?5, ?6, ?7, ?7)
       ON CONFLICT (target_kind, target_id) DO UPDATE SET
         open_reports = CASE WHEN status = 'open' THEN open_reports + 1 ELSE 1 END,
         weight = CASE WHEN status = 'open' THEN weight + excluded.weight ELSE excluded.weight END,
         first_at = CASE WHEN status = 'open' THEN first_at ELSE excluded.first_at END,
         snapshot = CASE WHEN status = 'open' THEN snapshot ELSE excluded.snapshot END,
         status = 'open', last_at = excluded.last_at`,
    ).bind(body.targetKind, body.targetId, scope, info.author, weight, snapshot, now),
  ]);
  const id = inserted?.results[0]?.id as number;
  if (!info.held && !info.removed)
    await maybeHoldForBrigading(env, body.targetKind, body.targetId, scope, info.author, now);
  return { id, duplicate: false };
}

/** 5 reports on one target within 10 minutes: hide it (not delete) until a moderator looks. */
async function maybeHoldForBrigading(
  env: Env,
  kind: ContentKind,
  id: string,
  scope: string,
  author: string,
  now: number,
): Promise<void> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n, (SELECT held FROM report_targets WHERE target_kind = ?1 AND target_id = ?2) AS held
     FROM reports WHERE target_kind = ?1 AND target_id = ?2 AND created_at > ?3`,
  )
    .bind(kind, id, now - BRIGADE_WINDOW_SECS)
    .first<{ n: number; held: number | null }>();
  if (!row || row.n < BRIGADE_REPORTS || row.held) return;
  await contentAdapter(kind)?.hold?.(env, id);
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE report_targets SET held = 1 WHERE target_kind = ?1 AND target_id = ?2",
    ).bind(kind, id),
    logStatement(
      env,
      {
        actor: "system",
        action: "hold",
        targetKind: kind,
        targetId: id,
        targetWallet: author,
        scope,
        reason: "report_burst",
      },
      now,
    ),
  ]);
}

/**
 * Which scope keys `wallet` may read the queue and log for. Global staff: every scope
 * (null). Others: only the scope they asked for, if they can view reports there.
 */
export async function viewableScope(
  env: Env,
  wallet: string,
  requested: string | undefined,
): Promise<string | null> {
  if (await globalRole(env, wallet)) return requested ?? null;
  const ref = requested ? parseScopeKey(requested) : null;
  if (!ref || ref.kind === "public")
    throw new ApiException("forbidden", "Pick a community you moderate");
  if (!(await canModerate(env, wallet, ref, "view_reports"))) {
    throw new ApiException("forbidden", "You can't see reports here");
  }
  return requested as string;
}

export interface QueueCursor {
  w: number;
  f: number;
  k: string;
  i: string;
}

export const encodeCursor = (c: unknown) => btoa(JSON.stringify(c));
export function decodeCursor<T>(raw: string | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(atob(raw)) as T;
  } catch {
    throw new ApiException("bad_request", "Bad cursor");
  }
}

export interface QueueItem {
  targetKind: string;
  targetId: string;
  scope: string;
  author: string | null;
  status: string;
  openReports: number;
  weight: number;
  held: boolean;
  labels: string[];
  snapshot: { text?: string; author?: string; createdAt?: number; url?: string } | null;
  reasons: Record<string, number>;
  notes: string[];
  firstAt: number;
  lastAt: number;
}

interface TargetRow {
  target_kind: string;
  target_id: string;
  scope: string;
  author: string | null;
  status: string;
  open_reports: number;
  weight: number;
  held: number;
  labels: string | null;
  snapshot: string | null;
  first_at: number;
  last_at: number;
}

/** One page of the queue: grouped by target, heaviest then oldest first. */
export async function listQueue(
  env: Env,
  scope: string | null,
  status: "open" | "actioned" | "dismissed",
  cursorRaw?: string,
): Promise<{ items: QueueItem[]; next: string | null }> {
  const c = decodeCursor<QueueCursor>(cursorRaw);
  const where = ["status = ?1"];
  const args: unknown[] = [status];
  if (scope) {
    args.push(scope);
    where.push(`scope = ?${args.length}`);
  }
  if (c) {
    args.push(c.w, c.f, c.k, c.i);
    const n = args.length;
    where.push(
      `(weight < ?${n - 3} OR (weight = ?${n - 3} AND (first_at > ?${n - 2} OR (first_at = ?${n - 2} AND (target_kind > ?${n - 1} OR (target_kind = ?${n - 1} AND target_id > ?${n}))))))`,
    );
  }
  const { results } = await env.DB.prepare(
    `SELECT target_kind, target_id, scope, author, status, open_reports, weight, held, labels, snapshot, first_at, last_at
     FROM report_targets WHERE ${where.join(" AND ")}
     ORDER BY weight DESC, first_at ASC, target_kind ASC, target_id ASC LIMIT ${QUEUE_PAGE + 1}`,
  )
    .bind(...args)
    .all<TargetRow>();
  const page = results.slice(0, QUEUE_PAGE);
  const reasons = new Map<string, { reasons: Record<string, number>; notes: string[] }>();
  if (page.length > 0) {
    // One read for the reasons and notes of every target on the page.
    const placeholders = page.map((_, i) => `(?${2 * i + 2}, ?${2 * i + 3})`).join(", ");
    const { results: rows } = await env.DB.prepare(
      `SELECT target_kind, target_id, reason, note FROM reports
       WHERE status = ?1 AND (target_kind, target_id) IN (VALUES ${placeholders})
       ORDER BY id DESC LIMIT 500`,
    )
      .bind(status, ...page.flatMap((t) => [t.target_kind, t.target_id]))
      .all<{ target_kind: string; target_id: string; reason: string; note: string | null }>();
    for (const r of rows) {
      const key = `${r.target_kind}:${r.target_id}`;
      const entry = reasons.get(key) ?? { reasons: {}, notes: [] };
      entry.reasons[r.reason] = (entry.reasons[r.reason] ?? 0) + 1;
      if (r.note && entry.notes.length < 5) entry.notes.push(r.note);
      reasons.set(key, entry);
    }
  }
  const items = page.map((t): QueueItem => {
    const extra = reasons.get(`${t.target_kind}:${t.target_id}`);
    return {
      targetKind: t.target_kind,
      targetId: t.target_id,
      scope: t.scope,
      author: t.author,
      status: t.status,
      openReports: t.open_reports,
      weight: t.weight,
      held: t.held === 1,
      labels: t.labels ? (JSON.parse(t.labels) as string[]) : [],
      snapshot: t.snapshot ? JSON.parse(t.snapshot) : null,
      reasons: extra?.reasons ?? {},
      notes: extra?.notes ?? [],
      firstAt: t.first_at,
      lastAt: t.last_at,
    };
  });
  const last = page[page.length - 1];
  const next =
    results.length > QUEUE_PAGE && last
      ? encodeCursor({ w: last.weight, f: last.first_at, k: last.target_kind, i: last.target_id })
      : null;
  return { items, next };
}

/**
 * Close a target without removing it: "dismissed" (nothing wrong: held content is restored,
 * reporters lose weight) or "actioned" (the moderator acted on the person instead).
 */
export async function resolveTarget(
  env: Env,
  actor: string,
  kind: ContentKind,
  id: string,
  status: "actioned" | "dismissed",
  reason: string,
): Promise<void> {
  const target = await env.DB.prepare(
    "SELECT scope, author, held FROM report_targets WHERE target_kind = ?1 AND target_id = ?2",
  )
    .bind(kind, id)
    .first<{ scope: string; author: string | null; held: number }>();
  if (!target) throw new ApiException("not_found", "Nothing reported here");
  await requirePermission(env, actor, target.scope, "view_reports");
  const now = nowSecs();
  if (status === "dismissed" && target.held) await contentAdapter(kind)?.restore(env, id);
  await env.DB.batch([
    ...closeReportsStatements(env, kind, id, status, actor, now),
    env.DB.prepare(
      "UPDATE report_targets SET held = 0 WHERE target_kind = ?1 AND target_id = ?2 AND ?3 = 'dismissed'",
    ).bind(kind, id, status),
    logStatement(
      env,
      {
        actor,
        action: status === "dismissed" ? "dismiss" : "resolve",
        targetKind: kind,
        targetId: id,
        targetWallet: target.author,
        scope: target.scope,
        reason,
      },
      now,
    ),
    // Flag bad-faith reporters among this target's reporters.
    env.DB.prepare(
      `UPDATE reporter_stats SET flagged = 1
       WHERE flagged = 0 AND dismissed >= ?1 AND actioned * 4 < actioned + dismissed
         AND wallet IN (SELECT reporter FROM reports WHERE target_kind = ?2 AND target_id = ?3)`,
    ).bind(FLAG_MIN_DISMISSED, kind, id),
  ]);
}

/** Flagged reporters (global staff only). */
export async function flaggedReporters(
  env: Env,
): Promise<{ wallet: string; actioned: number; dismissed: number }[]> {
  const { results } = await env.DB.prepare(
    "SELECT wallet, actioned, dismissed FROM reporter_stats WHERE flagged = 1 ORDER BY dismissed DESC LIMIT 50",
  ).all<{ wallet: string; actioned: number; dismissed: number }>();
  return results;
}

export { GLOBAL_SCOPE };
