// Owned by workstream: progression. The cron job that keeps XP, streaks, quests and
// achievements up to date from the indexer's read model.
//
// Each tick (one minute, sharing 10 ms CPU and 50 subrequests with the indexer and other jobs):
//   1. find settled or voided rounds that progression hasn't folded, or that changed since
//      (more tickets arrived, a ticket's entry was missing, or the rules changed): the last
//      6 hours from the rounds index, plus one page of a crawl over all rounds (backfill);
//   2. read those rounds' tickets (one query) and the players' saved state (one query);
//   3. per wallet, fold the new rounds onto the saved state when they come after its
//      watermark; otherwise refold the wallet's whole history and write only the differences;
//   4. write everything in one db.batch, then mark the rounds done.
// A crash anywhere leaves the rounds unmarked, so the next tick redoes them; the writes are
// keyed and deterministic, so redoing them changes nothing.
import {
  type CallAsset,
  DEFAULT_MODE,
  levelForXp,
  legAsset,
  modeForPool,
  RULES_VERSION,
  type SafecrackEvent,
} from "@safecrack/shared";
import type { Env } from "../lib/env";
import { log } from "../lib/log";
import {
  carryKeys,
  compareKey,
  type Earned,
  emptyState,
  type FoldRound,
  type FoldState,
  fold,
  type LedgerEntry,
  type PeriodAgg,
  periodKeysFor,
  type Season,
} from "./fold";
import { linkedTails } from "./linked";

/** Settled rounds this recent are checked every tick; older ones by the crawl. */
export const RECENT_SECS = 6 * 3600;
const CRAWL_PAGE = 25;
const MAX_ROUNDS = 4;
const MAX_WALLETS = 40;
/** Full refolds are heavier (whole history, 5 D1 calls each); at most 2 per tick, so a tick stays
 * around 20 D1 calls next to the indexer's ~13 (50 subrequests per invocation). */
const MAX_FULL = 2;
/** A round with tickets whose entry isn't indexed yet is retried at most this often. */
const PENDING_RETRY_SECS = 600;
/** D1 allows 100 bound parameters per statement. */
const PARAMS = 90;

export interface RoundRow {
  address: string;
  pool: string;
  state: number;
  result_mask: number | null;
  closed_sig: string | null;
  tickets: number;
  lock_ts: number | null;
  end_ts: number | null;
  opened_at: number | null;
  closed_at: number | null;
  tickets_seen: number | null;
  pending: number | null;
  rules_version: number | null;
  evaluated_at: number | null;
}

interface TicketRow {
  address: string;
  round: string;
  owner: string | null;
  picks: number | null;
  poster: string | null;
  entry_slot: number | null;
  entry_sig: string | null;
}

interface ProgressRow {
  wallet: string;
  xp_quests: number;
  rules_version: number;
  state: string;
}

/** A round counts at the time it settled: that orders the fold and picks its UTC day. */
export const roundTime = (r: Pick<RoundRow, "closed_at" | "end_ts" | "lock_ts" | "opened_at">) =>
  r.closed_at || r.end_ts || r.lock_ts || r.opened_at || 0;

const ROUND_COLS = `r.address, r.pool, r.state, r.result_mask, r.closed_sig, r.tickets, r.lock_ts,
  r.end_ts, r.opened_at, r.closed_at, p.tickets_seen, p.pending, p.rules_version, p.evaluated_at`;

export function needsEval(r: RoundRow, now: number): boolean {
  if (r.state !== 1 && r.state !== 2) return false;
  if (r.tickets_seen === null) return true;
  if (r.tickets_seen !== r.tickets || r.rules_version !== RULES_VERSION) return true;
  return (r.pending ?? 0) > 0 && (r.evaluated_at ?? 0) < now - PENDING_RETRY_SECS;
}

const chunk = <T>(xs: readonly T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};
const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

// ---------- small isolate caches (pools never change their legs; seasons rarely change)
let poolCache = new Map<string, { kind: number; assets: CallAsset[] }>();
let seasonCache: { at: number; seasons: Season[] } | null = null;

export function resetCaches() {
  poolCache = new Map();
  seasonCache = null;
}

export async function loadSeasons(db: D1Database, now: number): Promise<Season[]> {
  if (seasonCache && seasonCache.at > now - 300) return seasonCache.seasons;
  const rows = await db
    .prepare("SELECT id, starts_at, ends_at FROM seasons ORDER BY starts_at")
    .all<{ id: string; starts_at: number; ends_at: number }>();
  const seasons = rows.results.map((s) => ({ id: s.id, startsAt: s.starts_at, endsAt: s.ends_at }));
  seasonCache = { at: now, seasons };
  return seasons;
}

async function loadPools(db: D1Database, pools: string[]) {
  const missing = [...new Set(pools)].filter((p) => !poolCache.has(p));
  for (const part of chunk(missing, PARAMS)) {
    const rows = await db
      .prepare(`SELECT address, kind, legs FROM pools WHERE address IN (${marks(part.length)})`)
      .bind(...part)
      .all<{ address: string; kind: number; legs: string }>();
    for (const p of rows.results) {
      const legs = JSON.parse(p.legs) as { kind: number; a: number; b: number }[];
      poolCache.set(p.address, { kind: p.kind, assets: legs.map((l) => legAsset(l, p.kind)) });
    }
  }
  return poolCache;
}

/**
 * Any vault mode other than classic counts for "play a special vault". There's no mode
 * registry in D1 yet, so every pool is classic; pass the index here once it lands.
 */
export const isSpecialPool = (pool: string): boolean => modeForPool(pool) !== DEFAULT_MODE;

/** Rounds that need folding: recent ones every tick, plus one crawl page over all rounds. */
export async function findDirtyRounds(db: D1Database, now: number): Promise<RoundRow[]> {
  const recent = await db
    .prepare(
      `SELECT ${ROUND_COLS} FROM rounds r LEFT JOIN progression_rounds p ON p.round = r.address
       WHERE r.state IN (1, 2) AND r.lock_ts >= ?`,
    )
    .bind(now - RECENT_SECS)
    .all<RoundRow>();
  const cursorRow = await db
    .prepare("SELECT value FROM progression_cursor WHERE name = 'crawl'")
    .first<{ value: string | null }>();
  const cursor = cursorRow?.value ? (JSON.parse(cursorRow.value) as [number, string]) : null;
  const crawl = await db
    .prepare(
      `SELECT ${ROUND_COLS} FROM rounds r LEFT JOIN progression_rounds p ON p.round = r.address
       ${cursor ? "WHERE (r.lock_ts, r.address) < (?, ?)" : "WHERE r.lock_ts IS NOT NULL"}
       ORDER BY r.lock_ts DESC, r.address DESC LIMIT ${CRAWL_PAGE}`,
    )
    .bind(...(cursor ?? []))
    .all<RoundRow>();
  const last = crawl.results.at(-1);
  const next = crawl.results.length < CRAWL_PAGE || !last ? null : [last.lock_ts, last.address];
  await db
    .prepare(
      `INSERT INTO progression_cursor (name, value, updated_at) VALUES ('crawl', ?, ?)
       ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(next ? JSON.stringify(next) : null, now)
    .run();
  const byAddr = new Map<string, RoundRow>();
  for (const r of [...recent.results, ...crawl.results])
    if (needsEval(r, now)) byAddr.set(r.address, r);
  return [...byAddr.values()].sort((a, b) =>
    compareKey([roundTime(a), a.address], [roundTime(b), b.address]),
  );
}

const toFoldRound = (
  r: Pick<
    RoundRow,
    | "address"
    | "pool"
    | "state"
    | "result_mask"
    | "closed_sig"
    | "closed_at"
    | "end_ts"
    | "lock_ts"
    | "opened_at"
  >,
  tickets: TicketRow[],
): FoldRound => ({
  round: r.address,
  time: roundTime(r),
  state: r.state,
  resultMask: r.result_mask,
  closedSig: r.closed_sig,
  assets: poolCache.get(r.pool)?.assets ?? [],
  special: isSpecialPool(r.pool),
  tickets: tickets.map((t) => ({
    address: t.address,
    picks: t.picks as number,
    entrySlot: t.entry_slot,
    entrySig: t.entry_sig,
  })),
});

const complete = (t: TicketRow) => t.owner !== null && t.picks !== null;

/** Drop tickets that tail a linked wallet (a player's own second wallet): no progression. */
async function dropLinkedTails(db: D1Database, tickets: TicketRow[]): Promise<TicketRow[]> {
  const pairs = tickets
    .filter((t) => t.poster && t.owner && t.poster !== t.owner)
    .map((t) => [t.owner as string, t.poster as string] as [string, string]);
  if (!pairs.length) return tickets;
  const linked = await linkedTails(db, pairs);
  return tickets.filter((t) => !(t.poster && linked.has(`${t.owner}:${t.poster}`)));
}

// ---------- writes
const periodRow = (p: PeriodAgg) => {
  const { rounds, tickets, calls, correct, ...data } = p;
  return { rounds, tickets, calls, correct, data: JSON.stringify(data) };
};

export function parsePeriod(row: {
  rounds: number;
  tickets: number;
  calls: number;
  correct: number;
  data: string;
}): PeriodAgg {
  return {
    rounds: row.rounds,
    tickets: row.tickets,
    calls: row.calls,
    correct: row.correct,
    ...JSON.parse(row.data),
  };
}

function upsertPeriod(db: D1Database, wallet: string, key: string, p: PeriodAgg) {
  const row = periodRow(p);
  return db
    .prepare(
      `INSERT INTO progression_periods (wallet, period_key, rounds, tickets, calls, correct, data)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(wallet, period_key) DO UPDATE SET rounds = excluded.rounds,
         tickets = excluded.tickets, calls = excluded.calls, correct = excluded.correct, data = excluded.data
       WHERE progression_periods.data IS NOT excluded.data OR progression_periods.rounds IS NOT excluded.rounds
         OR progression_periods.tickets IS NOT excluded.tickets OR progression_periods.correct IS NOT excluded.correct`,
    )
    .bind(wallet, key, row.rounds, row.tickets, row.calls, row.correct, row.data);
}

function insertLedger(db: D1Database, wallet: string, e: LedgerEntry, upsert: boolean) {
  return db
    .prepare(
      `INSERT INTO xp_ledger (id, wallet, source, source_id, amount, reason, signature, rules_version, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO ${
         upsert
           ? `UPDATE SET amount = excluded.amount, reason = excluded.reason, signature = excluded.signature,
              rules_version = excluded.rules_version, created_at = excluded.created_at
              WHERE xp_ledger.amount IS NOT excluded.amount OR xp_ledger.reason IS NOT excluded.reason
                OR xp_ledger.signature IS NOT excluded.signature OR xp_ledger.created_at IS NOT excluded.created_at
                OR xp_ledger.rules_version IS NOT excluded.rules_version`
           : "NOTHING"
       }`,
    )
    .bind(
      e.id,
      wallet,
      e.source,
      e.sourceId,
      e.amount,
      e.reason,
      e.signature,
      RULES_VERSION,
      e.createdAt,
    );
}

function insertAchievement(db: D1Database, wallet: string, a: Earned, upsert: boolean) {
  return db
    .prepare(
      `INSERT INTO achievements_earned (wallet, achievement_id, tier, earned_at, round, evidence)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(wallet, achievement_id) DO ${
         upsert
           ? `UPDATE SET tier = excluded.tier, earned_at = excluded.earned_at, round = excluded.round,
              evidence = excluded.evidence
              WHERE achievements_earned.earned_at IS NOT excluded.earned_at
                OR achievements_earned.round IS NOT excluded.round
                OR achievements_earned.evidence IS NOT excluded.evidence
                OR achievements_earned.tier IS NOT excluded.tier`
           : "NOTHING"
       }
       RETURNING achievement_id, earned_at`,
    )
    .bind(wallet, a.id, a.tier, a.earnedAt, a.round, JSON.stringify(a.evidence));
}

function upsertProgress(
  db: D1Database,
  wallet: string,
  s: FoldState,
  xpQuests: number,
  now: number,
) {
  return db
    .prepare(
      `INSERT INTO player_progress (wallet, xp_total, xp_derived, xp_quests, level, rules_version,
         last_time, last_round, rounds, calls, correct, win_streak, best_win_streak, day_streak,
         best_day_streak, last_day, freezes, state, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(wallet) DO UPDATE SET xp_total = excluded.xp_derived + player_progress.xp_quests,
         xp_derived = excluded.xp_derived, level = excluded.level, rules_version = excluded.rules_version,
         last_time = excluded.last_time, last_round = excluded.last_round, rounds = excluded.rounds,
         calls = excluded.calls, correct = excluded.correct, win_streak = excluded.win_streak,
         best_win_streak = excluded.best_win_streak, day_streak = excluded.day_streak,
         best_day_streak = excluded.best_day_streak, last_day = excluded.last_day,
         freezes = excluded.freezes, state = excluded.state, updated_at = excluded.updated_at
       WHERE player_progress.state IS NOT excluded.state
         OR player_progress.rules_version IS NOT excluded.rules_version
         OR player_progress.xp_total IS NOT excluded.xp_derived + player_progress.xp_quests`,
    )
    .bind(
      wallet,
      s.xp + xpQuests,
      s.xp,
      xpQuests,
      levelForXp(s.xp + xpQuests),
      RULES_VERSION,
      s.last?.[0] ?? null,
      s.last?.[1] ?? null,
      s.rounds,
      s.calls,
      s.correct,
      s.win.current,
      s.win.best,
      s.day.current,
      s.day.best,
      s.day.last,
      s.day.freezes,
      JSON.stringify(s),
      now,
    );
}

// ---------- per-wallet evaluation
export interface Plan {
  stmts: D1PreparedStatement[];
  /** Indexes into stmts of achievement inserts (for AchievementUnlocked events). */
  achievementStmts: { index: number; wallet: string }[];
}

async function loadPeriods(
  db: D1Database,
  wanted: [string, string][],
): Promise<Map<string, PeriodAgg>> {
  const out = new Map<string, PeriodAgg>();
  for (const part of chunk(wanted, PARAMS / 2)) {
    const rows = await db
      .prepare(
        `SELECT wallet, period_key, rounds, tickets, calls, correct, data FROM progression_periods
         WHERE (wallet, period_key) IN (VALUES ${part.map(() => "(?, ?)").join(",")})`,
      )
      .bind(...part.flat())
      .all<{
        wallet: string;
        period_key: string;
        rounds: number;
        tickets: number;
        calls: number;
        correct: number;
        data: string;
      }>();
    for (const r of rows.results) out.set(`${r.wallet}|${r.period_key}`, parsePeriod(r));
  }
  return out;
}

/** Incremental: fold `rounds` onto each wallet's saved state. */
async function planIncremental(
  db: D1Database,
  items: { wallet: string; state: FoldState; xpQuests: number; rounds: FoldRound[] }[],
  seasons: Season[],
  now: number,
  plan: Plan,
): Promise<void> {
  const wanted: [string, string][] = [];
  for (const it of items) {
    const keys = new Set([
      ...carryKeys(it.state),
      ...it.rounds.flatMap((r) => periodKeysFor(r.time, seasons)),
    ]);
    for (const k of keys) wanted.push([it.wallet, k]);
  }
  const loaded = await loadPeriods(db, wanted);
  for (const it of items) {
    const periods = new Map<string, PeriodAgg>();
    for (const [w, k] of wanted) {
      const p = w === it.wallet ? loaded.get(`${w}|${k}`) : undefined;
      if (p) periods.set(k, p);
    }
    const before = new Map([...periods].map(([k, p]) => [k, JSON.stringify(p)]));
    const res = fold(it.wallet, it.state, it.rounds, seasons, periods);
    for (const e of res.ledger) plan.stmts.push(insertLedger(db, it.wallet, e, false));
    for (const a of res.achievements) {
      plan.achievementStmts.push({ index: plan.stmts.length, wallet: it.wallet });
      plan.stmts.push(insertAchievement(db, it.wallet, a, false));
    }
    for (const [k, p] of res.periods) {
      if (before.get(k) !== JSON.stringify(p)) plan.stmts.push(upsertPeriod(db, it.wallet, k, p));
    }
    plan.stmts.push(upsertProgress(db, it.wallet, res.state, it.xpQuests, now));
  }
}

type HistoryRow = TicketRow &
  Pick<
    RoundRow,
    | "pool"
    | "state"
    | "result_mask"
    | "closed_sig"
    | "closed_at"
    | "end_ts"
    | "lock_ts"
    | "opened_at"
  >;

/** Every settled or voided round a wallet has a complete ticket in. */
export async function walletHistory(db: D1Database, wallet: string): Promise<FoldRound[]> {
  const rows = await db
    .prepare(
      `SELECT t.address, t.round, t.owner, t.picks, t.poster, t.entry_slot, t.entry_sig,
              r.pool, r.state, r.result_mask, r.closed_sig, r.closed_at, r.end_ts, r.lock_ts, r.opened_at
       FROM tickets t JOIN rounds r ON r.address = t.round
       WHERE t.owner = ? AND t.picks IS NOT NULL AND r.state IN (1, 2)`,
    )
    .bind(wallet)
    .all<HistoryRow>();
  const tickets = (await dropLinkedTails(db, rows.results)) as HistoryRow[];
  await loadPools(
    db,
    tickets.map((t) => t.pool),
  );
  const byRound = new Map<string, HistoryRow[]>();
  for (const t of tickets) byRound.set(t.round, [...(byRound.get(t.round) ?? []), t]);
  return [...byRound].map(([round, ts]) =>
    toFoldRound({ ...(ts[0] as HistoryRow), address: round }, ts),
  );
}

/** Full refold of one wallet from its whole history; writes only rows that differ. */
export async function planFull(
  db: D1Database,
  wallet: string,
  seasons: Season[],
  now: number,
  plan: Plan,
): Promise<void> {
  const [history, ledger, achieved, periods, quests] = await Promise.all([
    walletHistory(db, wallet),
    db
      .prepare("SELECT id FROM xp_ledger WHERE wallet = ? AND source != 'quest'")
      .bind(wallet)
      .all<{ id: string }>(),
    db
      .prepare("SELECT achievement_id FROM achievements_earned WHERE wallet = ?")
      .bind(wallet)
      .all<{ achievement_id: string }>(),
    db
      .prepare("SELECT period_key FROM progression_periods WHERE wallet = ?")
      .bind(wallet)
      .all<{ period_key: string }>(),
    db
      .prepare(
        "SELECT COALESCE(SUM(amount), 0) AS xp FROM xp_ledger WHERE wallet = ? AND source = 'quest'",
      )
      .bind(wallet)
      .first<{ xp: number }>(),
  ]);
  const res = fold(wallet, emptyState(), history, seasons);
  const keepLedger = new Set(res.ledger.map((e) => e.id));
  const keepAch = new Set(res.achievements.map((a) => a.id));
  for (const { id } of ledger.results) {
    if (!keepLedger.has(id))
      plan.stmts.push(db.prepare("DELETE FROM xp_ledger WHERE id = ?").bind(id));
  }
  for (const { achievement_id } of achieved.results) {
    if (!keepAch.has(achievement_id))
      plan.stmts.push(
        db
          .prepare("DELETE FROM achievements_earned WHERE wallet = ? AND achievement_id = ?")
          .bind(wallet, achievement_id),
      );
  }
  for (const { period_key } of periods.results) {
    if (!res.periods.has(period_key))
      plan.stmts.push(
        db
          .prepare("DELETE FROM progression_periods WHERE wallet = ? AND period_key = ?")
          .bind(wallet, period_key),
      );
  }
  for (const e of res.ledger) plan.stmts.push(insertLedger(db, wallet, e, true));
  for (const a of res.achievements) plan.stmts.push(insertAchievement(db, wallet, a, true));
  for (const [k, p] of res.periods) plan.stmts.push(upsertPeriod(db, wallet, k, p));
  plan.stmts.push(upsertProgress(db, wallet, res.state, quests?.xp ?? 0, now));
}

const markRound = (db: D1Database, r: RoundRow, seen: number, pending: number, now: number) =>
  db
    .prepare(
      `INSERT INTO progression_rounds (round, tickets_seen, pending, rules_version, evaluated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(round) DO UPDATE SET tickets_seen = excluded.tickets_seen, pending = excluded.pending,
         rules_version = excluded.rules_version, evaluated_at = excluded.evaluated_at`,
    )
    .bind(r.address, seen, pending, RULES_VERSION, now);

export interface TickResult {
  rounds: number;
  wallets: number;
  full: number;
  unlocked: SafecrackEvent[];
}

/** Evaluate the given dirty rounds (oldest first). Exported for tests and the admin rebuild. */
export async function evaluateRounds(
  db: D1Database,
  dirty: RoundRow[],
  now: number,
): Promise<TickResult> {
  const result: TickResult = { rounds: 0, wallets: 0, full: 0, unlocked: [] };
  if (!dirty.length) return result;
  const chosen = dirty.slice(0, MAX_ROUNDS);
  const ticketRows = (
    await db
      .prepare(
        `SELECT address, round, owner, picks, poster, entry_slot, entry_sig FROM tickets
         WHERE round IN (${marks(chosen.length)})`,
      )
      .bind(...chosen.map((r) => r.address))
      .all<TicketRow>()
  ).results;
  await loadPools(
    db,
    chosen.map((r) => r.pool),
  );
  const usable = await dropLinkedTails(db, ticketRows.filter(complete));

  // Wallets per round; stop adding rounds once the wallet budget is used (at least one round).
  const rounds: { row: RoundRow; byWallet: Map<string, TicketRow[]> }[] = [];
  const wallets = new Set<string>();
  for (const row of chosen) {
    const byWallet = new Map<string, TicketRow[]>();
    for (const t of usable)
      if (t.round === row.address)
        byWallet.set(t.owner as string, [...(byWallet.get(t.owner as string) ?? []), t]);
    const added = [...byWallet.keys()].filter((w) => !wallets.has(w));
    if (rounds.length && wallets.size + added.length > MAX_WALLETS) break;
    for (const w of added) wallets.add(w);
    rounds.push({ row, byWallet });
  }

  const walletList = [...wallets];
  const saved = new Map<string, ProgressRow>();
  for (const part of chunk(walletList, PARAMS)) {
    const rows = await db
      .prepare(
        `SELECT wallet, xp_quests, rules_version, state FROM player_progress WHERE wallet IN (${marks(part.length)})`,
      )
      .bind(...part)
      .all<ProgressRow>();
    for (const r of rows.results) saved.set(r.wallet, r);
  }

  const seasons = await loadSeasons(db, now);
  const isFull = (w: string) => {
    const row = saved.get(w);
    if (!row) return false;
    const state = JSON.parse(row.state) as FoldState;
    if (row.rules_version !== RULES_VERSION || state.v !== RULES_VERSION) return true;
    return rounds.some(
      (r) =>
        r.byWallet.has(w) &&
        state.last !== null &&
        compareKey([roundTime(r.row), r.row.address], state.last) <= 0,
    );
  };
  // Keep a prefix of the rounds so at most MAX_FULL wallets need a full refold (always one round).
  const fullSet = new Set<string>();
  const kept: typeof rounds = [];
  for (const r of rounds) {
    const newFull = [...r.byWallet.keys()].filter((w) => !fullSet.has(w) && isFull(w));
    if (kept.length && fullSet.size + newFull.length > MAX_FULL) break;
    for (const w of newFull) fullSet.add(w);
    kept.push(r);
  }

  const plan: Plan = { stmts: [], achievementStmts: [] };
  const incremental: { wallet: string; state: FoldState; xpQuests: number; rounds: FoldRound[] }[] =
    [];
  const touched = new Set(kept.flatMap((r) => [...r.byWallet.keys()]));
  for (const w of touched) {
    if (fullSet.has(w)) continue;
    const row = saved.get(w);
    incremental.push({
      wallet: w,
      state: row ? (JSON.parse(row.state) as FoldState) : emptyState(),
      xpQuests: row?.xp_quests ?? 0,
      rounds: kept
        .filter((r) => r.byWallet.has(w))
        .map((r) => toFoldRound(r.row, r.byWallet.get(w) as TicketRow[])),
    });
  }
  await planIncremental(db, incremental, seasons, now, plan);
  for (const w of fullSet) await planFull(db, w, seasons, now, plan);
  for (const r of kept) {
    const all = ticketRows.filter((t) => t.round === r.row.address);
    plan.stmts.push(
      markRound(db, r.row, r.row.tickets, all.filter((t) => !complete(t)).length, now),
    );
  }

  const results = plan.stmts.length ? await db.batch(plan.stmts) : [];
  for (const { index, wallet } of plan.achievementStmts) {
    for (const row of (results[index]?.results ?? []) as {
      achievement_id: string;
      earned_at: number;
    }[]) {
      // Only fresh unlocks become events (a backfill shouldn't send old news).
      if (row.earned_at < now - 86_400) continue;
      result.unlocked.push({
        id: `${wallet}:achievement:${row.achievement_id}`,
        type: "AchievementUnlocked",
        version: 1,
        occurredAt: new Date(row.earned_at * 1000).toISOString(),
        source: "app",
        data: { user: wallet, achievementId: row.achievement_id },
      });
    }
  }
  result.rounds = kept.length;
  result.wallets = touched.size;
  result.full = fullSet.size;
  return result;
}

/** One cron tick. */
export async function progressionTick(env: Env, scheduledTime: number): Promise<TickResult | null> {
  if (env.FEATURE_PROGRESSION !== "on") return null;
  const now = Math.floor(scheduledTime / 1000);
  const dirty = await findDirtyRounds(env.DB, now);
  const res = await evaluateRounds(env.DB, dirty, now);
  if (res.unlocked.length) {
    try {
      await env.EVENTS.send({ events: res.unlocked });
    } catch (err) {
      log("warn", "progression.unlock_send_failed", { err: String(err) });
    }
  }
  if (res.rounds)
    log("info", "progression.tick", { rounds: res.rounds, wallets: res.wallets, full: res.full });
  return res;
}
