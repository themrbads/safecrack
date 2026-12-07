// Owned by workstream: social-graph. The activity feed: pull on read, no fan-out (ADR 0017).
//
// A page reads current follows and activity privacy, drops muted and blocked actors, and asks
// `activities` for the newest 30 rows of those actors in growing time windows (3 h, 12 h, 36 h,
// 72 h back from the cursor), stopping as soon as a page is full. Each window picks the cheaper
// of two plans (SCAN_SQL / seekSql below); most pages stop after the first window.
import { FEED_WINDOW_SECS, FOLLOW_CAP, LIST_PAGE } from "@safecrack/shared";
import type { Env } from "../lib/env";
import { profiles, safety } from "./deps";
import { mutedSet } from "./graph";

const WINDOWS_SECS = [3 * 3600, 12 * 3600, 36 * 3600, FEED_WINDOW_SECS];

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
  return btoa(JSON.stringify([c.id, c.t]))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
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
  /** Per query: plan, window rows, rows read (for logs). */
  plans: string[];
}

const COLS = "id, actor, kind, ref_type, ref_id, payload, occurred_at, created_at";
const visibleTicket = `((ref_type IS NOT 'ticket' AND kind NOT IN ('perfect_ticket', 'big_win'))
  OR NOT EXISTS (SELECT 1 FROM profiles WHERE wallet = activities.actor AND wallet_visibility = 'hidden'))`;
// Two plans for one window [floor, hi). "scan" reads the window's rows in id order and keeps the
// followed actors in memory: it reads every row in the window. "seek" jumps into the actor index
// once per followed actor (chunks of 96, D1 allows 100 bound values): about 2 rows read per actor
// even when the actor has nothing in the window. ids are dense, so `hi - floor` is the window's
// row count, and we pick the cheaper plan. Measured in test/social.test.ts with meta.rows_read.
const SCAN_SQL = `SELECT ${COLS} FROM activities NOT INDEXED
  WHERE id >= ? AND id < ? AND created_at >= ? AND ${visibleTicket} ORDER BY id DESC`;
const seekSql = (n: number) => `SELECT ${COLS} FROM activities INDEXED BY idx_activities_actor
  WHERE actor IN (${Array(n).fill("?").join(",")}) AND id >= ? AND id < ? AND created_at >= ? AND ${visibleTicket}
  ORDER BY id DESC LIMIT ?`;
const SEEK_COST_PER_ACTOR = 2;
/** A scan never returns more rows than this to the Worker (CPU and memory). */
const SCAN_MAX = 400;
const CHUNK = 96;

/** Newest activities of `actors`, below the cursor, at most 72 h old. */
export async function readActivities(
  env: Pick<Env, "DB">,
  actors: string[],
  cursor: FeedCursor | undefined,
  limit = LIST_PAGE,
  now = Math.floor(Date.now() / 1000),
): Promise<FeedPage> {
  if (!actors.length) return { rows: [], nextCursor: null, rowsRead: 0, plans: [] };
  const db = env.DB;
  const oldest = now - FEED_WINDOW_SECS;
  const need = limit + 1; // one extra row tells us there's another page
  const topT = Math.min(cursor?.t ?? now, now);
  const los = [...new Set(WINDOWS_SECS.map((span) => Math.max(oldest, topT - span)))];

  // One batch: the top id and, per window, the first id written at or after its start. ids rise
  // with created_at, so [floor, hi) is the window (created_at >= oldest still filters each row).
  const floorSql =
    "SELECT id FROM activities WHERE created_at >= ? ORDER BY created_at, id LIMIT 1";
  const heads = await db.batch<{ id: number | null }>([
    db.prepare("SELECT MAX(id) AS id FROM activities"),
    ...los.map((lo) => db.prepare(floorSql).bind(lo)),
  ]);
  let rowsRead = heads.reduce((n, r) => n + (r.meta.rows_read ?? 0), 0);
  const maxId = heads[0]?.results[0]?.id ?? 0;
  let hi = Math.min(cursor?.id ?? Number.MAX_SAFE_INTEGER, maxId + 1);
  const followed = new Set(actors);
  const found: ActivityRow[] = [];
  const plans: string[] = [`heads:${rowsRead}`];

  for (const [i] of los.entries()) {
    // No row written since this window began: the window is empty, try the wider one.
    const floor = heads[i + 1]?.results[0]?.id ?? hi;
    if (floor >= hi) continue;
    const size = hi - floor;
    const want = need - found.length;
    let read = 0;
    if (size <= Math.min(actors.length * SEEK_COST_PER_ACTOR, SCAN_MAX)) {
      const r = await db.prepare(SCAN_SQL).bind(floor, hi, oldest).all<ActivityRow>();
      read = r.meta.rows_read ?? 0;
      found.push(...r.results.filter((row) => followed.has(row.actor)).slice(0, want));
      plans.push(`scan:${size}:${read}`);
    } else {
      const stmts = [];
      for (let k = 0; k < actors.length; k += CHUNK) {
        const chunk = actors.slice(k, k + CHUNK);
        stmts.push(db.prepare(seekSql(chunk.length)).bind(...chunk, floor, hi, oldest, want));
      }
      const results = await db.batch<ActivityRow>(stmts);
      read = results.reduce((n, r) => n + (r.meta.rows_read ?? 0), 0);
      const merged = results.flatMap((r) => r.results).sort((a, b) => b.id - a.id);
      found.push(...merged.slice(0, want));
      plans.push(`seek:${size}:${read}`);
    }
    rowsRead += read;
    if (found.length >= need) break;
    hi = floor;
  }

  const rows = found.slice(0, limit);
  const last = rows[rows.length - 1];
  const nextCursor =
    found.length > limit && last ? encodeCursor({ id: last.id, t: last.created_at }) : null;
  return { rows, nextCursor, rowsRead, plans };
}

/** Accepted follows that still show their activity, excluding muted and blocked actors. */
export async function feedActors(env: Pick<Env, "DB">, viewer: string): Promise<string[]> {
  const [followed, muted, blocked] = await Promise.all([
    env.DB.prepare(
      `SELECT f.followee FROM follows f
       LEFT JOIN privacy_settings p ON p.wallet = f.followee
       WHERE f.follower = ? AND f.status = 'active' AND COALESCE(p.show_activity, 1) = 1
       ORDER BY f.created_at DESC, f.id DESC LIMIT ?`,
    )
      .bind(viewer, FOLLOW_CAP)
      .all<{ followee: string }>(),
    mutedSet(env, viewer, "feed"),
    safety.blockedSet(env, viewer),
  ]);
  return followed.results.flatMap(({ followee }) =>
    muted.has(followee) || blocked.has(followee) ? [] : [followee],
  );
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

export async function toItems(
  env: Pick<Env, "DB">,
  rows: ActivityRow[],
  viewer?: string,
): Promise<FeedItem[]> {
  const cards = await profiles.getProfileCards(
    env,
    rows.map((r) => r.actor),
    viewer,
    true,
  );
  return rows.flatMap((r) => {
    const actor = cards.get(r.actor);
    if (!actor) return [];
    // A ticket link, exact time or payout could connect the actor's handle to the chain.
    const chainTicket =
      r.ref_type === "ticket" || r.kind === "perfect_ticket" || r.kind === "big_win";
    if (actor.wallet === null && chainTicket) return [];
    return [
      {
        id: r.id,
        kind: r.kind,
        actor,
        ref: r.ref_type && r.ref_id ? { type: r.ref_type, id: r.ref_id } : null,
        payload: safeJson(r.payload),
        occurredAt: r.occurred_at,
      },
    ];
  });
}

function safeJson(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
