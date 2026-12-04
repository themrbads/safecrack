// Owned by workstream: social-graph. The activity feed: pull on read, no fan-out (ADR 0017).
//
// A page reads the viewer's followed ids (cached 60 s), drops muted and blocked actors, and asks
// `activities` for the newest 30 rows of those actors in growing time windows (3 h, 12 h, 36 h,
// 72 h back from the cursor). Each window is one db.batch: one statement per 100 actors (D1's
// bind limit), bounded below by the first id written in the window, so SQLite reads only that
// window's rows of those actors. Most pages stop after the first window.
import { FEED_WINDOW_SECS, LIST_PAGE } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { profiles, safety } from "./deps";
import { followingIds, mutedSet } from "./graph";

const WINDOWS_SECS = [3 * 3600, 12 * 3600, 36 * 3600, FEED_WINDOW_SECS];
const CHUNK = 99; // 99 actors + the other bound values stay under D1's 100 parameters

export interface ActivityRow {
  id: number;
  actor: string;
  kind: string;
  ref_type: string | null;
  ref_id: string | null;
  payload: string;
  occurred_at: number;
  created_at: number;
}

export interface FeedCursor {
  id: number;
  t: number;
}

export function encodeCursor(c: FeedCursor): string {
  return btoa(JSON.stringify([c.id, c.t])).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** undefined: no cursor; null: malformed. */
export function decodeCursor(raw: string | undefined): FeedCursor | undefined | null {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(atob(raw.replace(/-/g, "+").replace(/_/g, "/")));
    if (Array.isArray(v) && Number.isInteger(v[0]) && Number.isInteger(v[1])) {
      return { id: v[0], t: v[1] };
    }
  } catch {}
  return null;
}

export interface FeedPage {
  rows: ActivityRow[];
  nextCursor: string | null;
  /** D1 rows read by the activity queries (budget check in tests and logs). */
  rowsRead: number;
}

/** Newest activities of `actors`, below the cursor, at most 72 h old. */
export async function readActivities(
  env: Pick<Env, "DB">,
  actors: string[],
  cursor: FeedCursor | undefined,
  limit = LIST_PAGE,
  now = Math.floor(Date.now() / 1000),
): Promise<FeedPage> {
  if (!actors.length) return { rows: [], nextCursor: null, rowsRead: 0 };
  const db = env.DB;
  const oldest = now - FEED_WINDOW_SECS;
  const need = limit + 1; // one extra row tells us there's another page
  const topT = Math.min(cursor?.t ?? now, now);
  let hi = cursor?.id ?? Number.MAX_SAFE_INTEGER;
  let rowsRead = 0;
  const found: ActivityRow[] = [];

  for (const span of WINDOWS_SECS) {
    const lo = Math.max(oldest, topT - span);
    // First id written at or after `lo`: ids rise with created_at, so [floor, hi) is the window.
    const floorSql = "SELECT id FROM activities WHERE created_at >= ? ORDER BY created_at, id LIMIT 1";
    const stmts = [db.prepare(floorSql).bind(lo)];
    for (let i = 0; i < actors.length; i += CHUNK) {
      const chunk = actors.slice(i, i + CHUNK);
      stmts.push(
        db
          .prepare(
            `SELECT id, actor, kind, ref_type, ref_id, payload, occurred_at, created_at
             FROM activities
             WHERE actor IN (${chunk.map(() => "?").join(",")})
               AND id < ? AND id >= (${floorSql})
             ORDER BY id DESC LIMIT ?`,
          )
          .bind(...chunk, hi, lo, need - found.length),
      );
    }
    const results = await db.batch<ActivityRow & { id: number }>(stmts);
    for (const r of results) rowsRead += r.meta.rows_read ?? 0;
    const floor = (results[0]?.results[0] as { id: number } | undefined)?.id;
    const windowRows = results.slice(1).flatMap((r) => r.results);
    windowRows.sort((a, b) => b.id - a.id);
    found.push(...windowRows.slice(0, need - found.length));
    if (found.length >= need || floor === undefined || lo <= oldest) break;
    hi = Math.min(hi, floor);
  }

  const rows = found.slice(0, limit);
  const last = rows[rows.length - 1];
  const nextCursor =
    found.length > limit && last ? encodeCursor({ id: last.id, t: last.created_at }) : null;
  return { rows, nextCursor, rowsRead };
}

/** The ids a viewer's feed reads: followed, minus muted (any scope) and blocked. */
export async function feedActors(env: Pick<Env, "DB">, viewer: string): Promise<string[]> {
  const [followed, muted, blocked] = await Promise.all([
    followingIds(env, viewer),
    mutedSet(env, viewer, "feed"),
    safety.blockedSet(env, viewer),
  ]);
  return followed.filter((w) => !muted.has(w) && !blocked.has(w));
}

export interface FeedItem {
  id: number;
  kind: string;
  actor: Awaited<ReturnType<typeof profiles.getProfileCards>> extends Map<string, infer C>
    ? C
    : never;
  ref: { type: string; id: string } | null;
  payload: Record<string, unknown>;
  occurredAt: number;
}

export async function toItems(env: Pick<Env, "DB">, rows: ActivityRow[]): Promise<FeedItem[]> {
  const cards = await profiles.getProfileCards(
    env,
    rows.map((r) => r.actor),
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    actor: cards.get(r.actor) as FeedItem["actor"],
    ref: r.ref_type && r.ref_id ? { type: r.ref_type, id: r.ref_id } : null,
    payload: safeJson(r.payload),
    occurredAt: r.occurred_at,
  }));
}

function safeJson(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
