// Owned by workstream: solana-extras. What the bots say: public data only, read from D1 once per
// 15 s per isolate, so a command never waits on more than a cache hit and a slow reply never
// misses Discord's 3 second limit. A hidden wallet never appears: names come from profile cards.
import { CRYPTO_POOL } from "../lib/game/deployment";
import type { Env } from "../lib/env";
import { periodAt } from "../leaderboards/periods";
import { getProfileCards } from "../profiles/cards";

export interface VaultView {
  roundId: number | null;
  /** open | settled | void | none (no round yet). */
  state: "open" | "settled" | "void" | "none";
  lockTs: number | null;
  endTs: number | null;
  tickets: number;
  /** Play-USDC, whole units. */
  pot: number;
  stake: number;
}

export interface LeaderView {
  rank: number;
  name: string;
  /** 0 to 1. */
  accuracy: number;
  tickets: number;
}

export interface BotData {
  vault: VaultView;
  leaders: LeaderView[];
  at: number;
}

const TTL_MS = 15_000;
const USDC = 1_000_000;
let cached: { at: number; value: Promise<BotData> } | undefined;
export const resetBotData = () => {
  cached = undefined;
};

interface RoundRow {
  round_id: number | null;
  state: number;
  lock_ts: number | null;
  end_ts: number | null;
  tickets: number;
  pot: number | null;
}

async function read(env: Pick<Env, "DB">, now: number): Promise<BotData> {
  const week = periodAt("week", now).key;
  const [round, pool, board] = await env.DB.batch([
    env.DB.prepare(
      `SELECT round_id, state, lock_ts, end_ts, tickets, pot FROM rounds
       WHERE pool = ? ORDER BY lock_ts DESC LIMIT 1`,
    ).bind(CRYPTO_POOL),
    env.DB.prepare("SELECT stake, carry FROM pools WHERE address = ?").bind(CRYPTO_POOL),
    env.DB.prepare(
      `SELECT wallet, score, tickets FROM board_entries
       WHERE scope = 'global' AND period_key = ? AND metric = 'accuracy'
       ORDER BY score DESC, tickets DESC, last_slot, wallet LIMIT 12`,
    ).bind(week),
  ]);
  const r = (round?.results[0] as RoundRow | undefined) ?? null;
  const p = (pool?.results[0] as { stake: number; carry: number } | undefined) ?? null;
  const stake = (p?.stake ?? 0) / USDC;
  const state = !r ? "none" : r.state === 0 ? "open" : r.state === 1 ? "settled" : "void";
  const pot = r
    ? r.state === 1 && r.pot !== null
      ? r.pot / USDC
      : (r.tickets * (p?.stake ?? 0) + (p?.carry ?? 0)) / USDC
    : 0;

  const rows = (board?.results ?? []) as { wallet: string; score: number; tickets: number }[];
  const cards = await getProfileCards(
    env,
    rows.map((x) => x.wallet),
  );
  const leaders: LeaderView[] = [];
  for (const row of rows) {
    const card = cards.get(row.wallet);
    if (!card || card.hideFromBoards) continue; // opted out: skipped, never named
    // Only a handle is ever shown. A wallet address is not printed even when the owner made it
    // public: bot posts are copied around and indexed, and a handle is what players chose to show.
    const name = card.handle ?? card.displayName ?? "a player";
    leaders.push({
      rank: leaders.length + 1,
      name,
      accuracy: Math.max(0, Math.min(1, row.score)),
      tickets: row.tickets,
    });
    if (leaders.length === 5) break;
  }
  return {
    vault: {
      roundId: r?.round_id ?? null,
      state,
      lockTs: r?.lock_ts ?? null,
      endTs: r?.end_ts ?? null,
      tickets: r?.tickets ?? 0,
      pot,
      stake,
    },
    leaders,
    at: now,
  };
}

export function getBotData(env: Pick<Env, "DB">, nowMs = Date.now()): Promise<BotData> {
  if (!cached || nowMs - cached.at >= TTL_MS) {
    const value = read(env, Math.floor(nowMs / 1000));
    cached = { at: nowMs, value };
    value.catch(() => {
      if (cached?.value === value) cached = undefined;
    });
  }
  return cached.value;
}
