// Owned by workstream: vault-modes. The vault-mode registry (D1 `vault_modes`) and what the
// modes API shows about each mode pool.
//
// Read often, written rarely: every isolate keeps the rows, the pools' read-model numbers and
// the sponsor proofs for 60 s, so a busy minute costs three D1 reads per isolate. No KV writes.
// Writes (admin only) drop this isolate's cache; other isolates catch up within a minute.
import {
  MAX_LIVE_POOLS,
  LEG_OFF,
  LEGS,
  MODE_INFO,
  type ModeId,
  type ModeIndex,
  type ModeSchedule,
  type ModeTheme,
  modeIdSchema,
  modeIndex,
  modeWindow,
  scheduleSchema,
  themeSchema,
} from "@safecrack/shared";
import type { Env } from "../lib/env";

export const CACHE_MS = 60_000;
export { MAX_LIVE_POOLS };
/** Hard cap on rows read per refresh; the registry stays tiny (one row per mode pool). */
const MAX_ROWS = 200;

export interface ModeRow {
  pool: string;
  mode: string;
  title: string;
  theme: string;
  schedule: string;
  starts_at: number | null;
  ends_at: number | null;
  owner: string | null;
  tag: string | null;
  sponsor_wallet: string | null;
  sponsor_name: string | null;
  sponsor_url: string | null;
  status: "draft" | "live" | "ended";
  created_at: number;
  updated_at: number;
}

interface PoolNumbers {
  address: string;
  stake: number;
  round_secs: number;
  carry: number;
  legs: string;
  open_stakes: number;
  /** Lock time of the soonest open round that has not locked yet, as of the snapshot. */
  next_lock: number | null;
}

export interface Snapshot {
  rows: ModeRow[];
  pools: Map<string, PoolNumbers>;
  /** pool -> funder -> total funded (base units). Only PotFunded events the indexer stored. */
  funded: Map<string, Map<string, number>>;
  index: ModeIndex;
}

let cache: { at: number; snap: Promise<Snapshot> } | null = null;

export function resetModesCache(): void {
  cache = null;
}

/** Rows plus the numbers the API shows, one D1 batch per isolate per minute. */
export function snapshot(env: Env, now = Date.now()): Promise<Snapshot> {
  if (cache && now - cache.at < CACHE_MS) return cache.snap;
  const snap = readSnapshot(env, now);
  cache = { at: now, snap };
  snap.catch(() => {
    if (cache?.snap === snap) cache = null;
  });
  return snap;
}

async function readSnapshot(env: Env, now: number): Promise<Snapshot> {
  // One batch = one subrequest. The pool and sponsor reads join on the registry in SQL, so
  // they only ever touch mode pools.
  const [rows, pools, funded] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM vault_modes ORDER BY created_at, pool LIMIT ?`).bind(MAX_ROWS),
    env.DB.prepare(
      `SELECT p.address, p.stake, p.round_secs, p.carry, p.legs,
         COALESCE((SELECT SUM(r.tickets) FROM rounds r WHERE r.pool = p.address AND r.state = 0), 0)
           * p.stake AS open_stakes,
         (SELECT MIN(r.lock_ts) FROM rounds r
           WHERE r.pool = p.address AND r.state = 0 AND r.lock_ts > ?) AS next_lock
       FROM pools p JOIN vault_modes m ON m.pool = p.address`,
    ).bind(Math.floor(now / 1000)),
    env.DB.prepare(
      `SELECT e.pool, json_extract(e.envelope, '$.data.funder') AS funder,
         SUM(CAST(json_extract(e.envelope, '$.data.amount') AS INTEGER)) AS amount
       FROM chain_events e JOIN vault_modes m ON m.pool = e.pool
       WHERE e.type = 'PotFunded' GROUP BY e.pool, funder`,
    ),
  ]);
  const modeRows = (rows?.results ?? []) as ModeRow[];
  const fundedMap = new Map<string, Map<string, number>>();
  for (const f of (funded?.results ?? []) as { pool: string; funder: string; amount: number }[]) {
    const m = fundedMap.get(f.pool) ?? new Map<string, number>();
    m.set(f.funder, Number(f.amount));
    fundedMap.set(f.pool, m);
  }
  return {
    rows: modeRows,
    pools: new Map(((pools?.results ?? []) as PoolNumbers[]).map((p) => [p.address, p])),
    funded: fundedMap,
    index: modeIndex(modeRows),
  };
}

/** pool -> mode for stats, leaderboards and insights: `modeForPool(pool, await modeIndexFor(env))`. */
export async function modeIndexFor(env: Env): Promise<ModeIndex> {
  return (await snapshot(env)).index;
}

function parseJson<T>(
  text: string,
  schema: { safeParse(v: unknown): { success: boolean; data?: T } },
  fallback: T,
): T {
  try {
    const r = schema.safeParse(JSON.parse(text));
    return r.success ? (r.data as T) : fallback;
  } catch {
    return fallback;
  }
}

export interface ModeView {
  id: string;
  mode: ModeId;
  title: string;
  blurb: string;
  theme: ModeTheme;
  schedule: ModeSchedule;
  startsAt: number | null;
  endsAt: number | null;
  /** "live": taking tickets now; "upcoming": opens at `opensAt`. */
  phase: "live" | "upcoming" | "ended";
  opensAt: number | null;
  closesAt: number | null;
  owner: string | null;
  tag: string | null;
  /** Only when an indexed PotFunded proves `wallet` funded this pool's pot. */
  sponsor: { wallet: string; name: string; url: string | null; funded: string } | null;
  pool: {
    address: string;
    stake: string;
    roundSecs: number;
    liveCalls: number;
    /** Carry plus stakes in open rounds: what the next perfect ticket(s) can win. */
    pot: string;
    /** When the soonest open vault locks (unix seconds), or null if none is open: an idle pool opens rounds only now and then (ADR 0012 F). */
    nextLockAt: number | null;
  };
}

/** Rows the public API may show: status live, pool indexed, not past its end. */
export function views(snap: Snapshot, nowSecs: number): ModeView[] {
  const out: ModeView[] = [];
  for (const row of snap.rows) {
    const v = view(snap, row, nowSecs);
    if (v && row.status === "live" && v.phase !== "ended") out.push(v);
  }
  // Live first, then by next opening.
  return out.sort(
    (a, b) =>
      Number(b.phase === "live") - Number(a.phase === "live") ||
      (a.opensAt ?? 0) - (b.opensAt ?? 0) ||
      a.id.localeCompare(b.id),
  );
}

export function view(snap: Snapshot, row: ModeRow, nowSecs: number): ModeView | null {
  const mode = modeIdSchema.safeParse(row.mode);
  const pool = snap.pools.get(row.pool);
  // A row whose pool the indexer has not seen (typo, wrong cluster, not created yet) is hidden.
  if (!mode.success || mode.data === "classic" || !pool) return null;
  const schedule = parseJson<ModeSchedule>(row.schedule, scheduleSchema, { type: "always" });
  const theme = parseJson<ModeTheme>(row.theme, themeSchema, {});
  const w = modeWindow(schedule, row.starts_at, row.ends_at, nowSecs);
  const proven = row.sponsor_wallet
    ? snap.funded.get(row.pool)?.get(row.sponsor_wallet)
    : undefined;
  let legs: { kind: number }[] = [];
  try {
    legs = JSON.parse(pool.legs) as { kind: number }[];
  } catch {}
  return {
    id: row.pool,
    mode: mode.data,
    title: row.title,
    blurb: MODE_INFO[mode.data].blurb,
    theme,
    schedule,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    phase: w.ended || row.status === "ended" ? "ended" : w.open ? "live" : "upcoming",
    opensAt: w.opensAt,
    closesAt: w.closesAt,
    owner: row.owner,
    tag: row.tag,
    sponsor:
      row.sponsor_wallet && row.sponsor_name && proven && proven > 0
        ? {
            wallet: row.sponsor_wallet,
            name: row.sponsor_name,
            url: row.sponsor_url,
            funded: String(proven),
          }
        : null,
    pool: {
      address: pool.address,
      stake: String(pool.stake),
      roundSecs: pool.round_secs,
      liveCalls: LEGS - legs.filter((l) => l.kind === LEG_OFF).length,
      pot: String(Number(pool.carry) + Number(pool.open_stakes)),
      nextLockAt: pool.next_lock ?? null,
    },
  };
}
