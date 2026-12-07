// Owned by workstream: embed-portal. The widget's data: one vault, aggregates only.
// Reads the indexer's D1 read model (rounds, pools): about 4 row reads per cache miss, and a miss
// happens at most once per 5 s per isolate however many widgets are open. Every field is copied
// out by name, so a column added to those tables later can never leak into a public page.
import { LEGS } from "@safecrack/shared";
import type { EmbedPayload, EmbedVault } from "@safecrack/shared/embed";
import type { Env } from "../lib/env";
import { CRYPTO_POOL } from "../lib/game/deployment";
import { parseLegs, pct, splitOf } from "../insights/crowd";
import { runningTournament } from "./tournament";

/** Isolate cache lifetime and the browser/edge cache lifetime of the data route. */
export const EMBED_CACHE_SECS = 5;
/** Below this many tickets the crowd bar is hidden: with two tickets it would give away a pick. */
export const MIN_CROWD_TICKETS = 5;
const MICRO = 1_000_000;

interface RoundRow {
  round_id: number;
  lock_ts: number;
  end_ts: number;
  state: number;
  has_result: number;
  result_mask: number | null;
  pot: number | null;
  winners: number | null;
  tickets: number;
  pick_counts: string;
}
interface PoolRow {
  stake: number;
  carry: number;
  legs: string;
}

const play = (raw: number) => Math.round((raw / MICRO) * 100) / 100;
const bit = (m: number, i: number) => ((m >> i) & 1) === 1;

export function parseCounts(json: string): number[] {
  try {
    const a = JSON.parse(json) as unknown;
    return Array.isArray(a) ? a.slice(0, 32).map((n) => (Number.isFinite(n) ? Number(n) : 0)) : [];
  } catch {
    return [];
  }
}

/** Pure: a round row and its pool into the public shape. Tested without a database. */
export function toEmbedVault(r: RoundRow, pool: PoolRow, now: number): EmbedVault {
  const state =
    r.state === 1 ? "settled" : r.state === 2 ? "void" : now >= r.lock_ts ? "locked" : "open";
  const split = splitOf(parseCounts(r.pick_counts));
  const legs = parseLegs(pool.legs).slice(0, LEGS);
  const settled = state === "settled" && r.has_result === 1 && r.result_mask !== null;
  const pot =
    r.pot !== null && state !== "open" && state !== "locked"
      ? r.pot
      : // Before settlement the pot is every ticket's stake plus what earlier vaults carried over.
        r.tickets * pool.stake + pool.carry;
  return {
    id: r.round_id,
    state,
    lockTs: r.lock_ts,
    endTs: r.end_ts,
    pot: play(pot),
    ticketPrice: play(pool.stake),
    tickets: r.tickets,
    calls: legs.map((l, i) => ({
      label: l.label,
      yesPct: split.tickets >= MIN_CROWD_TICKETS ? pct(split.yes[i] ?? 0, split.tickets) : null,
      hit: settled ? bit(r.result_mask as number, i) : null,
    })),
    winners: settled ? (r.winners ?? 0) : null,
  };
}

const ROUND_COLS = `round_id, lock_ts, end_ts, state, has_result, result_mask, pot, winners, tickets, pick_counts`;

async function readVault(env: Env, which: string, now: number): Promise<EmbedVault | null> {
  const pool = await env.DB.prepare("SELECT stake, carry, legs FROM pools WHERE address = ?")
    .bind(CRYPTO_POOL)
    .first<PoolRow>();
  if (!pool) return null;
  if (which !== "current") {
    const row = await env.DB.prepare(
      `SELECT ${ROUND_COLS} FROM rounds WHERE pool = ? AND round_id = ?`,
    )
      .bind(CRYPTO_POOL, Number(which))
      .first<RoundRow>();
    return row ? toEmbedVault(row, pool, now) : null;
  }
  // The unique (pool, round_id) index makes this three row reads. "Current" is the vault still
  // open for calls; between vaults it is the newest one (locked, or just settled).
  const { results } = await env.DB.prepare(
    `SELECT ${ROUND_COLS} FROM rounds WHERE pool = ? AND round_id IS NOT NULL
     ORDER BY round_id DESC LIMIT 3`,
  )
    .bind(CRYPTO_POOL)
    .all<RoundRow>();
  const pick = results.find((r) => r.state === 0 && now < r.lock_ts) ?? results[0];
  return pick ? toEmbedVault(pick, pool, now) : null;
}

interface Hit {
  at: number;
  value: Promise<EmbedPayload | "missing">;
}
const memo = new Map<string, Hit>();
const MEMO_MAX = 64;

export function resetEmbedCache(): void {
  memo.clear();
}

/** The public payload for `which` ("current" or a round id), or null when that vault is unknown. */
export async function embedPayload(env: Env, which: string): Promise<EmbedPayload | null> {
  const nowMs = Date.now();
  let hit = memo.get(which);
  if (!hit || nowMs - hit.at >= EMBED_CACHE_SECS * 1000) {
    const now = Math.floor(nowMs / 1000);
    if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value as string);
    const value = (async () => {
      const [vault, tournament] = await Promise.all([
        readVault(env, which, now),
        runningTournament(env),
      ]);
      if (!vault && which !== "current") return "missing" as const;
      return { now, vault, tournament };
    })();
    hit = { at: nowMs, value };
    memo.set(which, hit);
    // A failed read is not remembered: the next request tries again.
    value.catch(() => memo.get(which) === hit && memo.delete(which));
  }
  const v = await hit.value;
  return v === "missing" ? null : v;
}
