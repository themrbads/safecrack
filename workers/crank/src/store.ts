// D1 access for the crank's own tables (migration 0028). Every function here is safe to run twice.
import { type Action, actionKey } from "@safecrack/shared/crank-plan";

export const LEASE_NAME = "crank";

export interface Lease {
  ok: boolean;
  holder: string;
  epoch: number;
  expiresAt: number;
}

/**
 * Take or renew the lease. One statement decides: it is taken when the row does not exist, is ours, or
 * has expired. A different holder gets a new epoch (+1), the same holder keeps its epoch. `ok` is false
 * when somebody else holds a live lease: the caller exits without doing anything.
 */
export async function acquireLease(
  db: D1Database,
  holder: string,
  now: number,
  ttlSecs: number,
): Promise<Lease> {
  const expiresAt = now + ttlSecs;
  const [, read] = await db.batch<{ holder: string; epoch: number; expires_at: number }>([
    db
      .prepare(
        `INSERT INTO crank_lease (name, holder, epoch, expires_at) VALUES (?1, ?2, 1, ?3)
         ON CONFLICT(name) DO UPDATE SET
           holder = ?2,
           epoch = CASE WHEN crank_lease.holder = ?2 THEN crank_lease.epoch ELSE crank_lease.epoch + 1 END,
           expires_at = ?3
         WHERE crank_lease.holder = ?2 OR crank_lease.expires_at <= ?4`,
      )
      .bind(LEASE_NAME, holder, expiresAt, now),
    db
      .prepare("SELECT holder, epoch, expires_at FROM crank_lease WHERE name = ?1")
      .bind(LEASE_NAME),
  ]);
  const row = read?.results[0];
  if (!row) return { ok: false, holder: "", epoch: 0, expiresAt: 0 };
  return {
    ok: row.holder === holder,
    holder: row.holder,
    epoch: row.epoch,
    expiresAt: row.expires_at,
  };
}

/** Give the lease back (shutdown or a mode change) so the next loop need not wait for the TTL. */
export async function releaseLease(db: D1Database, holder: string): Promise<void> {
  await db
    .prepare("UPDATE crank_lease SET expires_at = 0 WHERE name = ?1 AND holder = ?2")
    .bind(LEASE_NAME, holder)
    .run();
}

export interface RunRow {
  action: Action;
  status: "sent" | "confirmed" | "skipped" | "failed";
  signature?: string | null;
  errorCode?: string | null;
  attempts?: number;
  source: "loop" | "workflow" | "sweep";
  epoch?: number | null;
  startedAt: number;
  finishedAt?: number | null;
}

const round = (a: Action): string | null => ("round" in a ? a.round : null);
const roundId = (a: Action): number | null => ("roundId" in a ? a.roundId : null);

export async function insertRun(db: D1Database, r: RunRow): Promise<number> {
  const res = await db
    .prepare(
      `INSERT INTO crank_runs (action_key, action, pool, round, round_id, status, signature, attempts, error_code, source, epoch, started_at, finished_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
    )
    .bind(
      actionKey(r.action),
      r.action.type,
      r.action.pool,
      round(r.action),
      roundId(r.action),
      r.status,
      r.signature ?? null,
      r.attempts ?? 1,
      r.errorCode ?? null,
      r.source,
      r.epoch ?? null,
      r.startedAt,
      r.finishedAt ?? null,
    )
    .run();
  return res.meta.last_row_id;
}

export async function finishRun(
  db: D1Database,
  id: number,
  f: { status: RunRow["status"]; errorCode?: string | null; attempts?: number; finishedAt: number },
): Promise<void> {
  await db
    .prepare(
      "UPDATE crank_runs SET status = ?2, error_code = ?3, attempts = COALESCE(?4, attempts), finished_at = ?5 WHERE id = ?1",
    )
    .bind(id, f.status, f.errorCode ?? null, f.attempts ?? null, f.finishedAt)
    .run();
}

/** Has this action been sent, or confirmed, since `since`? (the loop's backstop uses it) */
export async function recentlyTried(db: D1Database, key: string, since: number): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT 1 AS x FROM crank_runs WHERE action_key = ?1 AND started_at >= ?2 AND status IN ('sent','confirmed') LIMIT 1",
    )
    .bind(key, since)
    .first();
  return row !== null;
}

/** Which of these signatures did this Worker send? Used by the Railway guard. */
export async function ownSignatures(db: D1Database, sigs: readonly string[]): Promise<Set<string>> {
  if (sigs.length === 0) return new Set();
  const marks = sigs.map((_, i) => `?${i + 1}`).join(",");
  const { results } = await db
    .prepare(`SELECT signature FROM crank_runs WHERE signature IN (${marks})`)
    .bind(...sigs)
    .all<{ signature: string }>();
  return new Set(results.map((r) => r.signature));
}

/** Record what the planner wanted, first time only. Returns when each key was first planned. */
export async function recordShadow(
  db: D1Database,
  actions: readonly Action[],
  now: number,
): Promise<Map<string, number>> {
  const planned = new Map<string, number>();
  if (actions.length === 0) return planned;
  await db.batch(
    actions.map((a) =>
      db
        .prepare(
          `INSERT INTO crank_shadow_log (action_key, action, pool, round, round_id, detail, planned_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT(action_key) DO NOTHING`,
        )
        .bind(
          actionKey(a),
          a.type,
          a.pool,
          round(a),
          roundId(a),
          JSON.stringify(
            a.type === "record_price"
              ? { phase: a.phase }
              : a.type === "claim"
                ? { tickets: a.tickets.length }
                : a.type === "open_round"
                  ? { lockTs: a.lockTs }
                  : {},
          ),
          now,
        ),
    ),
  );
  const keys = actions.map(actionKey);
  const marks = keys.map((_, i) => `?${i + 1}`).join(",");
  const { results } = await db
    .prepare(`SELECT action_key, planned_at FROM crank_shadow_log WHERE action_key IN (${marks})`)
    .bind(...keys)
    .all<{ action_key: string; planned_at: number }>();
  for (const r of results) planned.set(r.action_key, r.planned_at);
  return planned;
}

export async function setState(
  db: D1Database,
  key: string,
  value: unknown,
  now: number,
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO crank_state (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = ?3",
    )
    .bind(key, JSON.stringify(value), now)
    .run();
}

export async function getStates(
  db: D1Database,
): Promise<Record<string, { value: unknown; updatedAt: number }>> {
  const { results } = await db
    .prepare("SELECT key, value, updated_at FROM crank_state")
    .all<{ key: string; value: string; updated_at: number }>();
  const out: Record<string, { value: unknown; updatedAt: number }> = {};
  for (const r of results) {
    try {
      out[r.key] = { value: JSON.parse(r.value), updatedAt: r.updated_at };
    } catch {
      // a corrupt row is skipped, never fatal
    }
  }
  return out;
}
