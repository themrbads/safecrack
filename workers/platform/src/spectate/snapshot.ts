// Owned by workstream: spectator-events (ADR 0025). The public snapshot of a vault: the same
// object for every viewer, built from the indexer's read model and cached per isolate for 30 s.
// Counts only: no wallet, no list of players, and no crowd lean until enough tickets and players.
import { LEG_OFF } from "@safecrack/shared";
import {
  leanVisible,
  SPECTATE_LIMITS,
  type SpectateLeg,
  type SpectateRound,
  type SpectateSnapshot,
} from "@safecrack/shared/spectate";
import { type LegConfig, parseLegs, splitOf } from "../insights/crowd";
import type { Env } from "../lib/env";

export interface RoundRow {
  address: string;
  pool: string;
  round_id: number | null;
  lock_ts: number | null;
  end_ts: number | null;
  state: number;
  has_result: number;
  result_mask: number | null;
  pot: number | null;
  winners: number | null;
  share: number | null;
  tickets: number;
  pick_counts: string;
}

export interface PoolRow {
  stake: number;
  carry: number;
  legs: string;
}

const ROUND_COLS = `address, pool, round_id, lock_ts, end_ts, state, has_result, result_mask,
  pot, winners, share, tickets, pick_counts`;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const validTarget = (s: string): boolean => BASE58.test(s);

function parseCounts(json: string): number[] {
  try {
    const raw = JSON.parse(json) as unknown;
    return Array.isArray(raw) ? raw.map((n) => (Number.isFinite(n) ? Number(n) : 0)) : [];
  } catch {
    return [];
  }
}

export function statusOf(r: Pick<RoundRow, "state" | "lock_ts">, nowSecs: number) {
  if (r.state === 1) return "settled" as const;
  if (r.state === 2) return "voided" as const;
  return r.lock_ts !== null && nowSecs >= r.lock_ts ? ("locked" as const) : ("open" as const);
}

/** One round as a spectator sees it. Pure: table-tested without a database. */
export function shapeRound(
  r: RoundRow,
  pool: PoolRow | null,
  players: number,
  nowSecs: number,
): SpectateRound {
  const legs: LegConfig[] = parseLegs(pool?.legs);
  const status = statusOf(r, nowSecs);
  const shown = leanVisible(r.tickets, players);
  const split = splitOf(parseCounts(r.pick_counts));
  const settled = status === "settled" && r.has_result === 1 && r.result_mask !== null;
  const mask = r.result_mask ?? 0;
  const view: SpectateLeg[] = legs.map((leg, i) => {
    const off = leg.kind === LEG_OFF;
    const yes = split.yes[i] ?? 0;
    return {
      label: leg.label,
      off,
      yesPct: shown && !off && r.tickets > 0 ? Math.round((yes / r.tickets) * 100) : null,
      result: settled && !off ? ((mask >> i) & 1) === 1 : null,
    };
  });
  const live = (pool?.carry ?? 0) + (pool?.stake ?? 0) * r.tickets;
  return {
    address: r.address,
    roundId: r.round_id,
    pool: r.pool,
    status,
    lockTs: r.lock_ts,
    endTs: r.end_ts,
    tickets: r.tickets,
    players,
    pot: String(status === "settled" && r.pot !== null ? r.pot : live),
    winners: status === "settled" ? r.winners : null,
    share: status === "settled" && r.share !== null ? String(r.share) : null,
    resultMask: settled ? mask : null,
    legs: view,
    leanShown: shown,
  };
}

/** The rounds row for a round address, or a pool's newest open round (else its newest closed one). */
async function resolve(
  db: D1Database,
  target: string,
): Promise<{ kind: "round" | "pool"; row: RoundRow } | null> {
  const direct = await db
    .prepare(`SELECT ${ROUND_COLS} FROM rounds WHERE address = ?1`)
    .bind(target)
    .first<RoundRow>();
  if (direct) return { kind: "round", row: direct };
  const open = await db
    .prepare(
      `SELECT ${ROUND_COLS} FROM rounds WHERE pool = ?1 AND state = 0
         ORDER BY lock_ts DESC LIMIT 1`,
    )
    .bind(target)
    .first<RoundRow>();
  if (open) return { kind: "pool", row: open };
  const last = await db
    .prepare(`SELECT ${ROUND_COLS} FROM rounds WHERE pool = ?1 ORDER BY lock_ts DESC LIMIT 1`)
    .bind(target)
    .first<RoundRow>();
  return last ? { kind: "pool", row: last } : null;
}

export async function buildSnapshot(
  env: Pick<Env, "DB">,
  target: string,
  nowMs: number,
): Promise<SpectateSnapshot | null> {
  const hit = await resolve(env.DB, target);
  if (!hit) return null;
  const nowSecs = Math.floor(nowMs / 1000);
  const [poolRes, recentRes] = await env.DB.batch<PoolRow | RoundRow>([
    env.DB.prepare("SELECT stake, carry, legs FROM pools WHERE address = ?1").bind(hit.row.pool),
    env.DB.prepare(
      `SELECT ${ROUND_COLS} FROM rounds WHERE pool = ?1 AND state = 1 AND address <> ?2
           ORDER BY closed_at DESC LIMIT ?3`,
    ).bind(hit.row.pool, hit.row.address, SPECTATE_LIMITS.recentReveals),
  ]);
  const pool = ((poolRes?.results ?? [])[0] as PoolRow | undefined) ?? null;
  const recentRows = (recentRes?.results ?? []) as RoundRow[];
  const addrs = [hit.row.address, ...recentRows.map((r) => r.address)];
  // Distinct wallets per round: a number only. Hidden-wallet players count like everyone else.
  const counts = await env.DB.prepare(
    `SELECT round, COUNT(DISTINCT owner) AS players FROM tickets
         WHERE round IN (${addrs.map(() => "?").join(",")}) AND owner IS NOT NULL GROUP BY round`,
  )
    .bind(...addrs)
    .all<{ round: string; players: number }>();
  const players = new Map((counts.results ?? []).map((r) => [r.round, r.players]));
  const shape = (r: RoundRow) => shapeRound(r, pool, players.get(r.address) ?? 0, nowSecs);
  return {
    target: { kind: hit.kind, id: target },
    serverTime: nowMs,
    round: shape(hit.row),
    recent: recentRows.map(shape),
    chatRoom: `vault:${hit.row.address}`,
    livePool: hit.row.pool,
  };
}

// ---------------------------------------------------------------------------------------------
// The per-isolate cache: the same answer for every viewer for 30 s (the Cache API does nothing on
// *.workers.dev). Unknown targets are remembered too, so a scan of random addresses costs one
// D1 read per address per 30 s per isolate at most.

const cache = new Map<string, { at: number; snap: SpectateSnapshot | null }>();
const CACHE_MAX = 256;

export function resetSnapshotCache(): void {
  cache.clear();
}

export async function cachedSnapshot(
  env: Pick<Env, "DB">,
  target: string,
  nowMs: number = Date.now(),
): Promise<SpectateSnapshot | null> {
  const hit = cache.get(target);
  if (hit && nowMs - hit.at < SPECTATE_LIMITS.snapshotCacheMs) return hit.snap;
  const snap = await buildSnapshot(env, target, nowMs);
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(target, { at: nowMs, snap });
  return snap;
}
