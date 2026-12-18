// Play limits and cool-off (ADR 0036 B). Chosen by the player, enforced server-side in
// /game/prepare, /game/relay and the faucet by the owner's wallet address. Honest boundary: a
// transaction sent outside the app (straight to the program) can't be blocked without a program
// change. The player's own tools only: nothing here is a punishment.
//
// Rules: lowering a limit applies at once; raising or removing one waits 24 h; a cool-off
// (24 h, 7 d, 30 d) can only be extended, never ended early.
import {
  COOL_OFF_HOURS,
  type CoolOffHours,
  LIMIT_RAISE_DELAY_SECS,
  type PlayLimitRefusal,
  type PlayLimitsState,
  type PlayLimitSettings,
  type PlayLimitsUpdate,
} from "@safecrack/shared/security";
import type { Env } from "../lib/env";
import { ApiException } from "../lib/errors";
import { flagOn, nextUtcMidnight, utcDay } from "./flags";

export interface LimitsRow {
  limits: PlayLimitSettings;
  pending: Partial<PlayLimitSettings> | null;
  pendingAt: number | null;
  coolOffUntil: number | null;
}

export const EMPTY_ROW: LimitsRow = {
  limits: { dailyTickets: null, reminderMinutes: null },
  pending: null,
  pendingAt: null,
  coolOffUntil: null,
};

/** True when `next` is stricter than `current` (null means no limit, so any number is stricter). */
const stricter = (current: number | null, next: number | null): boolean =>
  next !== null && (current === null || next < current);

/** A waiting change whose time has come becomes the limit. Pure. */
export function settle(row: LimitsRow, now: number): LimitsRow {
  if (!row.pending || row.pendingAt === null || now < row.pendingAt) return row;
  return { ...row, limits: { ...row.limits, ...row.pending }, pending: null, pendingAt: null };
}

/** Apply a player's update. Stricter values land now, looser ones wait 24 h. Pure. */
export function applyUpdate(row: LimitsRow, update: PlayLimitsUpdate, now: number): LimitsRow {
  const settled = settle(row, now);
  const limits = { ...settled.limits };
  const pending: Partial<PlayLimitSettings> = { ...(settled.pending ?? {}) };
  for (const key of ["dailyTickets", "reminderMinutes"] as const) {
    const next = update[key];
    if (next === undefined) continue;
    delete pending[key];
    if (next === limits[key]) continue;
    if (stricter(limits[key], next)) (limits as Record<string, number | null>)[key] = next;
    else (pending as Record<string, number | null>)[key] = next;
  }
  const waiting = Object.keys(pending).length > 0;
  return {
    ...settled,
    limits,
    pending: waiting ? pending : null,
    // Every loosening request restarts the 24 h wait for what is still pending.
    pendingAt: waiting ? now + LIMIT_RAISE_DELAY_SECS : null,
  };
}

/** Start or extend a cool-off. It can only move later, so no request can shorten it. Pure. */
export function startCoolOff(row: LimitsRow, hours: CoolOffHours, now: number): LimitsRow {
  if (!COOL_OFF_HOURS.includes(hours)) throw new RangeError("bad cool-off length");
  const until = now + hours * 3600;
  return { ...row, coolOffUntil: Math.max(row.coolOffUntil ?? 0, until) };
}

/** Why a play action is refused right now, or null. Pure. */
export function refusalFor(
  row: LimitsRow,
  ticketsToday: number,
  now: number,
  add = 0,
): PlayLimitRefusal | null {
  if (row.coolOffUntil !== null && now < row.coolOffUntil) {
    return { reason: "cool_off", until: row.coolOffUntil };
  }
  const daily = row.limits.dailyTickets;
  if (add > 0 && daily !== null && ticketsToday + add > daily) {
    return { reason: "daily_limit", until: nextUtcMidnight(now) };
  }
  return null;
}

interface DbRow {
  daily_tickets: number | null;
  reminder_minutes: number | null;
  pending: string | null;
  pending_at: number | null;
  cool_off_until: number | null;
}

export async function readRow(env: Env, wallet: string, now: number): Promise<LimitsRow> {
  const r = await env.DB.prepare(
    `SELECT daily_tickets, reminder_minutes, pending, pending_at, cool_off_until
       FROM play_limits WHERE wallet = ?1`,
  )
    .bind(wallet)
    .first<DbRow>();
  if (!r) return EMPTY_ROW;
  let pending: Partial<PlayLimitSettings> | null = null;
  try {
    pending = r.pending ? (JSON.parse(r.pending) as Partial<PlayLimitSettings>) : null;
  } catch {
    pending = null;
  }
  return settle(
    {
      limits: {
        dailyTickets: r.daily_tickets,
        reminderMinutes: r.reminder_minutes as PlayLimitSettings["reminderMinutes"],
      },
      pending,
      pendingAt: r.pending_at,
      coolOffUntil: r.cool_off_until,
    },
    now,
  );
}

export async function writeRow(
  env: Env,
  wallet: string,
  row: LimitsRow,
  now: number,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO play_limits (wallet, daily_tickets, reminder_minutes, pending, pending_at, cool_off_until, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT (wallet) DO UPDATE SET daily_tickets = ?2, reminder_minutes = ?3, pending = ?4,
       pending_at = ?5, cool_off_until = MAX(COALESCE(play_limits.cool_off_until, 0), COALESCE(?6, 0)) , updated_at = ?7`,
  )
    .bind(
      wallet,
      row.limits.dailyTickets,
      row.limits.reminderMinutes,
      row.pending ? JSON.stringify(row.pending) : null,
      row.pendingAt,
      row.coolOffUntil,
      now,
    )
    .run();
}

export async function ticketsOn(env: Env, wallet: string, day: string): Promise<number> {
  const r = await env.DB.prepare("SELECT tickets FROM play_counters WHERE wallet = ?1 AND day = ?2")
    .bind(wallet, day)
    .first<{ tickets: number }>();
  return r?.tickets ?? 0;
}

export async function stateFor(env: Env, wallet: string, now: number): Promise<PlayLimitsState> {
  const row = await readRow(env, wallet, now);
  const coolOffUntil =
    row.coolOffUntil !== null && row.coolOffUntil > now ? row.coolOffUntil : null;
  return {
    enabled: true,
    limits: row.limits,
    pending:
      row.pending && row.pendingAt !== null
        ? {
            limits: { ...row.limits, ...row.pending },
            effectiveAt: row.pendingAt,
          }
        : null,
    ticketsToday: await ticketsOn(env, wallet, utcDay(now)),
    coolOffUntil,
    now,
  };
}

const refuse = (r: PlayLimitRefusal): never => {
  throw new ApiException(
    "forbidden",
    r.reason === "cool_off"
      ? "You asked for a break and it hasn't ended yet"
      : "You reached the daily ticket limit you set",
    r,
  );
};

/**
 * /game/prepare and the faucet: refuse while a cool-off lasts, and (prepare) when today's count
 * already reached the daily limit. Does nothing unless FEATURE_PLAY_LIMITS is "on". One D1 read
 * for wallets without limits.
 */
export async function enforcePlayLimits(
  env: Env,
  wallet: string,
  opts: { ticket?: boolean } = {},
  now = Math.floor(Date.now() / 1000),
): Promise<void> {
  if (!flagOn(env, "FEATURE_PLAY_LIMITS")) return;
  const row = await readRow(env, wallet, now);
  const daily = row.limits.dailyTickets;
  const today = opts.ticket && daily !== null ? await ticketsOn(env, wallet, utcDay(now)) : 0;
  const r = refusalFor(row, today, now, opts.ticket ? 1 : 0);
  if (r) refuse(r);
}

/**
 * /game/relay: reserve one ticket against today's limit before sending, atomically (one upsert
 * that returns the new count). Returns a function that gives the reservation back when the send
 * fails. Wallets without a daily limit write nothing.
 */
export async function reserveTicket(
  env: Env,
  wallet: string,
  now = Math.floor(Date.now() / 1000),
): Promise<() => Promise<void>> {
  const none = async () => {};
  if (!flagOn(env, "FEATURE_PLAY_LIMITS")) return none;
  const row = await readRow(env, wallet, now);
  const cool = refusalFor(row, 0, now);
  if (cool) refuse(cool);
  const daily = row.limits.dailyTickets;
  if (daily === null) return none;
  const day = utcDay(now);
  const counted = await env.DB.prepare(
    `INSERT INTO play_counters (wallet, day, tickets) VALUES (?1, ?2, 1)
     ON CONFLICT (wallet, day) DO UPDATE SET tickets = tickets + 1 RETURNING tickets`,
  )
    .bind(wallet, day)
    .first<{ tickets: number }>();
  const give = async () => {
    await env.DB.prepare(
      "UPDATE play_counters SET tickets = MAX(tickets - 1, 0) WHERE wallet = ?1 AND day = ?2",
    )
      .bind(wallet, day)
      .run();
  };
  if ((counted?.tickets ?? 1) > daily) {
    await give();
    refuse({ reason: "daily_limit", until: nextUtcMidnight(now) });
  }
  return give;
}
