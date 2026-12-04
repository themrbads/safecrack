// Owned by workstream: moderation. Moderator actions (F5.8.03–07): remove content, warn, mute,
// ban, lift, undo. Every action checks the permission in its scope, refuses protected targets,
// writes one sanctions row and one append-only mod_log row, and tells the player.
// Rules: docs/adr/0013-safety-model.md, decision 2.
import {
  type ContentKind,
  GLOBAL_SCOPE,
  MUTE_DURATIONS,
  type MuteDuration,
  NOT_AVAILABLE,
  type Permission,
  parseScopeKey,
  permissionsFor,
  type ReasonCode,
  type ScopeRef,
  scopeKey,
} from "@safecrack/shared/safety";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { log } from "../lib/log";
import { notify } from "../notifications/notify";
import { contentAdapter, scopePolicy } from "./registry";
import { adminWallets, forgetSanctions, globalRole } from "./sanctions";
import { canModerate, roleIn } from "./index";

/** Undo is offered for this long after an action. */
export const UNDO_WINDOW_SECS = 600;
/** More removals than this by one moderator within MASS_WINDOW_SECS pauses them. */
export const MASS_REMOVALS = 20;
export const MASS_WINDOW_SECS = 600;
export const PAUSE_SECS = 3600;
/** Removed text is kept this long for appeals (retention job nulls it after). */
export const REMOVED_TEXT_SECS = 30 * 86_400;

const nowSecs = () => Math.floor(Date.now() / 1000);

/** "global" or a scope key; global is only for global staff. */
export type ActionScope = string;

function scopeRefOf(scope: ActionScope): ScopeRef | null {
  return scope === GLOBAL_SCOPE ? null : parseScopeKey(scope);
}

/** Throws 403 unless `actor` holds `permission` in `scope` and isn't paused. */
export async function requirePermission(
  env: Env,
  actor: string,
  scope: ActionScope,
  permission: Permission,
): Promise<void> {
  const pause = await env.DB.prepare(
    "SELECT until FROM mod_pauses WHERE wallet = ?1 AND until > ?2",
  )
    .bind(actor, nowSecs())
    .first<{ until: number }>();
  if (pause) {
    throw new ApiException("forbidden", "Your moderator tools are paused for a while", {
      until: pause.until,
    });
  }
  const ref = scopeRefOf(scope);
  let allowed = false;
  if (ref) allowed = await canModerate(env, actor, ref, permission);
  else if (scope === GLOBAL_SCOPE)
    allowed = permissionsFor(await globalRole(env, actor)).includes(permission);
  if (!allowed) throw new ApiException("forbidden", DENIED);
}

const DENIED = "You can't do that here";

/**
 * requirePermission for acting on a named thing: someone with no site role who lacks the
 * permission gets the same 404 as for a thing that doesn't exist, so probing ids reveals nothing.
 */
export async function requirePermissionHidden(
  env: Env,
  actor: string,
  scope: ActionScope,
  permission: Permission,
): Promise<void> {
  try {
    await requirePermission(env, actor, scope, permission);
  } catch (err) {
    if (err instanceof ApiException && err.message === DENIED && !(await globalRole(env, actor))) {
      throw new ApiException("not_found", NOT_AVAILABLE);
    }
    throw err;
  }
}

/**
 * A moderator can't act on themselves, on global staff (unless they are a global admin), or on
 * the owner or an admin of the scope (unless they are global staff).
 */
export async function assertNotProtected(
  env: Env,
  actor: string,
  target: string,
  scope: ActionScope,
): Promise<void> {
  if (actor === target) throw new ApiException("forbidden", "You can't act on yourself");
  const [actorGlobal, targetGlobal] = await Promise.all([
    globalRole(env, actor),
    globalRole(env, target),
  ]);
  if (targetGlobal && actorGlobal !== "global_admin") {
    throw new ApiException("forbidden", "You can't act on a site moderator");
  }
  if (targetGlobal === "global_admin") {
    throw new ApiException("forbidden", "You can't act on a site admin");
  }
  const ref = scopeRefOf(scope);
  if (ref && !actorGlobal) {
    // Without a way to read roles a policy can't tell an owner from a member: refuse.
    if (typeof scopePolicy(ref.kind).roleOf !== "function") {
      log("error", "safety.no_role_of", { kind: ref.kind });
      throw new ApiException("forbidden", "You can't act here");
    }
    const role = await roleIn(env, target, ref);
    if (role === "owner" || role === "admin") {
      throw new ApiException("forbidden", "You can't act on an owner or admin");
    }
  }
}

interface LogRow {
  actor: string;
  action: string;
  targetKind: string;
  targetId: string;
  targetWallet?: string | null;
  scope: string;
  reason: string;
  note?: string | null;
  sanctionId?: number | null;
  undoOf?: number | null;
}

/**
 * `afterInsert`: for the statement right after an INSERT into sanctions in the same batch. The
 * row is written only if that insert went through (changes() > 0) and points at it, so a
 * conditional insert that was skipped leaves no log row.
 */
export function logStatement(
  env: Env,
  row: LogRow,
  now = nowSecs(),
  afterInsert = false,
): D1PreparedStatement {
  if (afterInsert) {
    return env.DB.prepare(
      `INSERT INTO mod_log (actor, action, target_kind, target_id, target_wallet, scope, reason, note, sanction_id, undo_of, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, last_insert_rowid(), ?10, ?11 WHERE changes() > 0 RETURNING id`,
    ).bind(
      row.actor,
      row.action,
      row.targetKind,
      row.targetId,
      row.targetWallet ?? null,
      row.scope,
      row.reason,
      row.note ?? null,
      null,
      row.undoOf ?? null,
      now,
    );
  }
  return env.DB.prepare(
    `INSERT INTO mod_log (actor, action, target_kind, target_id, target_wallet, scope, reason, note, sanction_id, undo_of, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) RETURNING id`,
  ).bind(
    row.actor,
    row.action,
    row.targetKind,
    row.targetId,
    row.targetWallet ?? null,
    row.scope,
    row.reason,
    row.note ?? null,
    row.sanctionId ?? null,
    row.undoOf ?? null,
    now,
  );
}

const NOTICE_TEXT: Record<string, string> = {
  warn: "A moderator sent you a warning.",
  mute: "A moderator muted you for a while.",
  ban: "A moderator banned you.",
  remove: "A moderator removed something you posted.",
};

/** Best effort and idempotent (dedupeKey): a retry of an action that already happened tells again. */
async function tellPlayer(
  env: Env,
  wallet: string,
  kind: string,
  sanctionId: number,
  reason: string,
): Promise<void> {
  try {
    await notifyPlayer(env, wallet, kind, sanctionId, reason);
  } catch (err) {
    log("error", "safety.notice_failed", { sanctionId, err: String(err) });
  }
}

function notifyPlayer(env: Env, wallet: string, kind: string, sanctionId: number, reason: string) {
  return notify(env, {
    kind: "moderation_notice",
    to: wallet,
    ref: { type: "sanction", id: String(sanctionId) },
    dedupeKey: `sanction:${sanctionId}`,
    data: {
      title: "A note from the moderators",
      text: `${NOTICE_TEXT[kind] ?? "A moderator acted on your account."} Reason: ${reason.replace(/_/g, " ")}. You can appeal.`,
      url: "/settings/safety",
    },
  });
}

export interface SanctionInput {
  actor: string;
  wallet: string;
  scope: ActionScope;
  kind: "warn" | "mute" | "ban";
  reason: ReasonCode;
  note?: string;
  /** Mutes: one of the fixed lengths. */
  duration?: MuteDuration;
  /** Bans: optional expiry in seconds from now. */
  banSecs?: number;
}

export async function issueSanction(
  env: Env,
  input: SanctionInput,
): Promise<{ sanctionId: number; logId: number; created: boolean }> {
  await requirePermission(env, input.actor, input.scope, input.kind);
  await assertNotProtected(env, input.actor, input.wallet, input.scope);
  const now = nowSecs();
  let expiresAt: number | null = null;
  if (input.kind === "mute") {
    if (!input.duration) throw new ApiException("bad_request", "Pick how long to mute for");
    expiresAt = now + MUTE_DURATIONS[input.duration];
  } else if (input.kind === "ban" && input.banSecs) {
    expiresAt = now + input.banSecs;
  }
  // Mutes and bans don't stack: while one is active, asking again returns it. The condition is
  // part of the insert, so a double click (or two moderators) can't create two. Warnings stack.
  const guard =
    input.kind === "warn"
      ? ""
      : `WHERE NOT EXISTS (SELECT 1 FROM sanctions WHERE wallet = ?1 AND scope = ?2 AND kind = ?3
           AND lifted_at IS NULL AND (expires_at IS NULL OR expires_at > ?7))`;
  const [inserted, logged] = await env.DB.batch<{ id: number }>([
    env.DB.prepare(
      `INSERT INTO sanctions (wallet, scope, kind, reason, note, issued_by, created_at, expires_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 ${guard} RETURNING id`,
    ).bind(
      input.wallet,
      input.scope,
      input.kind,
      input.reason,
      input.note ?? null,
      input.actor,
      now,
      expiresAt,
    ),
    logStatement(
      env,
      {
        actor: input.actor,
        action: input.kind,
        targetKind: "user",
        targetId: input.wallet,
        targetWallet: input.wallet,
        scope: input.scope,
        reason: input.reason,
        note: input.note,
      },
      now,
      true,
    ),
  ]);
  forgetSanctions(input.wallet);
  const sanctionId = inserted?.results[0]?.id;
  if (sanctionId === undefined) {
    const existing = await env.DB.prepare(
      `SELECT s.id, (SELECT id FROM mod_log WHERE sanction_id = s.id ORDER BY id LIMIT 1) AS log_id
       FROM sanctions s WHERE wallet = ?1 AND scope = ?2 AND kind = ?3 AND lifted_at IS NULL
         AND (expires_at IS NULL OR expires_at > ?4) ORDER BY id DESC LIMIT 1`,
    )
      .bind(input.wallet, input.scope, input.kind, now)
      .first<{ id: number; log_id: number | null }>();
    if (!existing) throw new ApiException("conflict", "Try that again");
    await tellPlayer(env, input.wallet, input.kind, existing.id, input.reason);
    return { sanctionId: existing.id, logId: existing.log_id ?? 0, created: false };
  }
  await tellPlayer(env, input.wallet, input.kind, sanctionId, input.reason);
  return { sanctionId, logId: logged?.results[0]?.id as number, created: true };
}

export interface RemoveInput {
  actor: string;
  kind: ContentKind;
  id: string;
  reason: ReasonCode;
  note?: string;
}

/**
 * Remove one piece of content through its adapter (tombstone), keep its text 30 days for
 * appeals, close its reports as actioned, and pause a moderator removing too much too fast.
 * Idempotent: removing something already removed by a moderator returns that action.
 */
export async function removeContent(
  env: Env,
  input: RemoveInput,
): Promise<{ sanctionId: number; logId: number; created: boolean }> {
  const adapter = contentAdapter(input.kind);
  if (!adapter)
    throw new ApiException("bad_request", "This kind of content can't be moderated yet");
  const info = await adapter.describe(env, input.id);
  if (!info) throw new ApiException("not_found", NOT_AVAILABLE);
  const scope = scopeKey(info.scope);
  await requirePermissionHidden(env, input.actor, scope, "remove_content");
  await assertNotProtected(env, input.actor, info.author, scope);
  const active = await activeRemoval(env, input.kind, input.id);
  if (active) {
    await tellPlayer(env, info.author, "remove", active.sanctionId, input.reason);
    return { ...active, created: false };
  }
  // Checked before acting, and again inside the insert below, so parallel removals can't
  // overshoot the cap.
  await enforceMassRemovalCap(env, input.actor, nowSecs());
  await adapter.remove(env, input.id, input.reason);
  const now = nowSecs();
  const snapshot = JSON.stringify({ text: info.text, createdAt: info.createdAt, url: info.url });
  // One batch: the sanction (skipped if a concurrent request already removed this), its log row
  // and the closed reports. If the batch fails the content is put back.
  let batch: D1Result<{ id: number }>[];
  try {
    batch = await env.DB.batch<{ id: number }>([
      env.DB.prepare(
        `INSERT INTO sanctions (wallet, scope, kind, reason, note, target_kind, target_id, snapshot, issued_by, created_at)
         SELECT ?1, ?2, 'remove', ?3, ?4, ?5, ?6, ?7, ?8, ?9
         WHERE NOT EXISTS (SELECT 1 FROM sanctions WHERE kind = 'remove' AND target_kind = ?5 AND target_id = ?6 AND lifted_at IS NULL)
           AND (SELECT COUNT(*) FROM mod_log WHERE actor = ?8 AND action = 'remove' AND created_at > ?10) < ?11
         RETURNING id`,
      ).bind(
        info.author,
        scope,
        input.reason,
        input.note ?? null,
        input.kind,
        input.id,
        snapshot,
        input.actor,
        now,
        now - MASS_WINDOW_SECS,
        MASS_REMOVALS,
      ),
      logStatement(
        env,
        {
          actor: input.actor,
          action: "remove",
          targetKind: input.kind,
          targetId: input.id,
          targetWallet: info.author,
          scope,
          reason: input.reason,
          note: input.note,
        },
        now,
        true,
      ),
      ...closeReportsStatements(env, input.kind, input.id, "actioned", input.actor, now, true),
    ]);
  } catch (err) {
    await adapter.restore(env, input.id).catch(() => {});
    throw err;
  }
  const sanctionId = batch[0]?.results[0]?.id;
  if (sanctionId === undefined) {
    const existing = await activeRemoval(env, input.kind, input.id);
    if (!existing) {
      // Nobody removed it, so the cap refused the insert: put the content back and pause.
      await adapter.restore(env, input.id).catch(() => {});
      await enforceMassRemovalCap(env, input.actor, nowSecs());
      throw new ApiException("conflict", "Try that again");
    }
    await tellPlayer(env, info.author, "remove", existing.sanctionId, input.reason);
    return { ...existing, created: false };
  }
  await tellPlayer(env, info.author, "remove", sanctionId, input.reason);
  return { sanctionId, logId: batch[1]?.results[0]?.id as number, created: true };
}

/** The moderator removal still in force for a piece of content, with its log row. */
async function activeRemoval(
  env: Env,
  kind: string,
  id: string,
): Promise<{ sanctionId: number; logId: number } | null> {
  const row = await env.DB.prepare(
    `SELECT s.id, (SELECT id FROM mod_log WHERE sanction_id = s.id ORDER BY id LIMIT 1) AS log_id
     FROM sanctions s WHERE s.kind = 'remove' AND s.target_kind = ?1 AND s.target_id = ?2 AND s.lifted_at IS NULL
     ORDER BY s.id DESC LIMIT 1`,
  )
    .bind(kind, id)
    .first<{ id: number; log_id: number | null }>();
  return row ? { sanctionId: row.id, logId: row.log_id ?? 0 } : null;
}

/**
 * Close every open report on a target and credit or debit the reporters' weight.
 * Three statements, so it runs inside the caller's batch.
 */
export function closeReportsStatements(
  env: Env,
  kind: string,
  id: string,
  status: "actioned" | "dismissed",
  actor: string,
  now: number,
  /** Only if a moderator removal of this target is in force (a removal the cap refused closes nothing). */
  onlyIfRemoved = false,
): D1PreparedStatement[] {
  const column = status === "actioned" ? "actioned" : "dismissed";
  const guard = onlyIfRemoved
    ? " AND EXISTS (SELECT 1 FROM sanctions WHERE kind = 'remove' AND target_kind = ?1 AND target_id = ?2 AND lifted_at IS NULL)"
    : "";
  return [
    env.DB.prepare(
      `INSERT INTO reporter_stats (wallet, ${column}, updated_at)
       SELECT reporter, COUNT(*), ?3 FROM reports
       WHERE target_kind = ?1 AND target_id = ?2 AND status = 'open' AND reporter != 'system'${guard}
       GROUP BY reporter
       ON CONFLICT (wallet) DO UPDATE SET ${column} = ${column} + excluded.${column}, updated_at = excluded.updated_at`,
    ).bind(kind, id, now),
    env.DB.prepare(
      `UPDATE reports SET status = ?3, handled_by = ?4, handled_at = ?5
       WHERE target_kind = ?1 AND target_id = ?2 AND status = 'open'${guard}`,
    ).bind(kind, id, status, actor, now),
    env.DB.prepare(
      `UPDATE report_targets SET status = ?3, open_reports = 0, handled_by = ?4, handled_at = ?5
       WHERE target_kind = ?1 AND target_id = ?2${guard}`,
    ).bind(kind, id, status, actor, now),
  ];
}

/** Admins told when a moderator is paused: at most this many, so one pause stays a few writes. */
const PAUSE_NOTICES = 10;

/**
 * More than MASS_REMOVALS removals by one moderator in 10 minutes pauses them for an hour. Checked
 * before the removal runs, so the one that would pass the cap does not execute.
 */
async function enforceMassRemovalCap(env: Env, actor: string, now: number): Promise<void> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM mod_log WHERE actor = ?1 AND action = 'remove' AND created_at > ?2",
  )
    .bind(actor, now - MASS_WINDOW_SECS)
    .first<{ n: number }>();
  if ((row?.n ?? 0) < MASS_REMOVALS) return;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO mod_pauses (wallet, until, reason, created_at) VALUES (?1, ?2, 'mass_removal', ?3)
       ON CONFLICT (wallet) DO UPDATE SET until = excluded.until, reason = excluded.reason, created_at = excluded.created_at`,
    ).bind(actor, now + PAUSE_SECS, now),
    logStatement(
      env,
      {
        actor: "system",
        action: "pause",
        targetKind: "user",
        targetId: actor,
        targetWallet: actor,
        scope: GLOBAL_SCOPE,
        reason: "mass_removal",
      },
      now,
    ),
  ]);
  log("warn", "safety.moderator_paused", { removals: row?.n });
  const hour = Math.floor(now / 3600);
  for (const admin of [...adminWallets(env)].slice(0, PAUSE_NOTICES)) {
    await notify(env, {
      kind: "moderation_notice",
      to: admin,
      ref: { type: "moderator", id: actor },
      dedupeKey: `pause:${actor}:${hour}`,
      data: {
        title: "A moderator was paused",
        text: `More than ${MASS_REMOVALS} removals in 10 minutes. Their tools are paused for an hour.`,
        url: "/mod?tab=log",
      },
    });
  }
  throw new ApiException("forbidden", "Your moderator tools are paused for a while", {
    until: now + PAUSE_SECS,
  });
}

interface SanctionRow {
  id: number;
  wallet: string;
  scope: string;
  kind: string;
  reason: string;
  target_kind: string | null;
  target_id: string | null;
  issued_by: string;
  created_at: number;
  lifted_at: number | null;
}

export async function getSanction(env: Env, id: number): Promise<SanctionRow | null> {
  return env.DB.prepare(
    `SELECT id, wallet, scope, kind, reason, target_kind, target_id, issued_by, created_at, lifted_at
     FROM sanctions WHERE id = ?1`,
  )
    .bind(id)
    .first<SanctionRow>();
}

const PERMISSION_FOR: Record<string, Permission> = {
  remove: "remove_content",
  warn: "warn",
  mute: "mute",
  ban: "ban",
};

/**
 * Lift a sanction (and restore removed content through its adapter). Used by lift, undo and a
 * reversed appeal; `action` names it in the log. Idempotent: lifting twice is a no-op.
 */
export async function liftSanction(
  env: Env,
  opts: {
    actor: string;
    sanctionId: number;
    reason: string;
    action: "lift" | "undo" | "appeal_reversed";
    undoOf?: number;
    skipPermission?: boolean;
  },
): Promise<SanctionRow> {
  const s = await getSanction(env, opts.sanctionId);
  if (!s) throw new ApiException("not_found", "No such action");
  if (!opts.skipPermission) {
    await requirePermission(env, opts.actor, s.scope, PERMISSION_FOR[s.kind] ?? "ban");
  }
  if (s.lifted_at) return s;
  if (s.kind === "remove" && s.target_kind && s.target_id) {
    await contentAdapter(s.target_kind as ContentKind)?.restore(env, s.target_id);
  }
  const now = nowSecs();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE sanctions SET lifted_at = ?2, lifted_by = ?3 WHERE id = ?1 AND lifted_at IS NULL",
    ).bind(s.id, now, opts.actor),
    logStatement(
      env,
      {
        actor: opts.actor,
        action: s.kind === "remove" && opts.action === "lift" ? "restore" : opts.action,
        targetKind: s.target_kind ?? "user",
        targetId: s.target_id ?? s.wallet,
        targetWallet: s.wallet,
        scope: s.scope,
        reason: opts.reason,
        sanctionId: s.id,
        undoOf: opts.undoOf,
      },
      now,
    ),
  ]);
  forgetSanctions(s.wallet);
  return { ...s, lifted_at: now };
}

/** Undo your own action (or any, as a global admin) within 10 minutes. */
export async function undoAction(env: Env, actor: string, logId: number): Promise<void> {
  const row = await env.DB.prepare(
    "SELECT id, actor, sanction_id, created_at FROM mod_log WHERE id = ?1",
  )
    .bind(logId)
    .first<{ id: number; actor: string; sanction_id: number | null; created_at: number }>();
  if (!row?.sanction_id) throw new ApiException("not_found", "Nothing to undo");
  const isAdmin = (await globalRole(env, actor)) === "global_admin";
  if (row.actor !== actor && !isAdmin)
    throw new ApiException("forbidden", "Only the moderator who acted can undo");
  if (nowSecs() - row.created_at > UNDO_WINDOW_SECS) {
    throw new ApiException("conflict", "Undo is only possible for 10 minutes");
  }
  await liftSanction(env, {
    actor,
    sanctionId: row.sanction_id,
    reason: "undo",
    action: "undo",
    undoOf: row.id,
    skipPermission: row.actor === actor,
  });
}
