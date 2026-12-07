// Owned by workstream: progression. The cron job that keeps XP, streaks, quests and
// achievements up to date from the indexer's read model.
//
// Each tick (one minute, sharing 10 ms CPU and 50 subrequests with the indexer and other jobs):
//   1. find settled or voided rounds that progression hasn't folded, or that changed since
//      (state, result, close time or ticket count differ from the fingerprint it folded, a
//      ticket's entry was missing, or the rules changed): the last 6 hours first, then one page
//      of a crawl over all rounds, oldest to newest (backfill);
//   2. read those rounds' tickets (one query) and the players' saved state (one query);
//   3. take (round, wallet) pairs in order, wallets sorted within a round, until the budget is
//      used: MAX_WALLETS wallets and MAX_FULL full refolds, strictly (no exceptions). A round
//      cut short records how far it got (`wip`) and is finished by later ticks;
//   4. per wallet, fold the new rounds onto the saved state when they come after its
//      watermark; otherwise refold the wallet's whole history and write only the differences;
//   5. write everything in one db.batch with the round marks, then move the crawl cursor past
//      the rounds that are done.
// A crash anywhere leaves the rounds unmarked, so the next tick redoes them; the writes are
// keyed and deterministic, so redoing them changes nothing.
//
// Only rounds of the deployed pools count, with a real stake and at least two players: anyone
// can create a pool (and a manual-resolver pool can post any result), so others would be free XP.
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
import { deployment, RELAY_POOLS, USDC } from "../lib/game/deployment";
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
export const MAX_WALLETS = 40;
/** Full refolds are heavier (whole history: 2 to 3 D1 calls each); at most 2 per tick, so a tick
 * stays under 30 D1 calls next to the indexer's ~13 (50 subrequests per invocation). */
export const MAX_FULL = 2;
/** Pools whose rounds count: the live crypto and sports pools and the retired ones ops ran. */
export const PROGRESSION_POOLS: ReadonlySet<string> = new Set([
  ...RELAY_POOLS,
  ...deployment.retiredPools.map((p) => p.address),
]);
/** A round counts only with a ticket price of at least 1 play-USDC... */
export const MIN_STAKE = USDC;
/** ...and tickets from at least two different wallets. */
export const MIN_OWNERS = 2;
/** A round with tickets whose entry isn't indexed yet is retried at most this often. */
const PENDING_RETRY_SECS = 600;
/** ...and not at all once the round is a day old (a ticket whose owner never shows up). */
const PENDING_GIVE_UP_SECS = 86_400;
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
  fingerprint: string | null;
  wip: string | null;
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
  r.end_ts, r.opened_at, r.closed_at, p.tickets_seen, p.pending, p.rules_version, p.fingerprint,
  p.wip, p.evaluated_at`;

/** What a fold of this round depends on; any change means fold it again. */
export const fingerprint = (r: Pick<RoundRow, "state" | "result_mask" | "closed_at" | "tickets">) =>
  `${r.state}:${r.result_mask ?? ""}:${r.closed_at ?? ""}:${r.tickets}`;

/** Settled but the result isn't indexed yet (a settle without event logs): wait for it. */
const notReady = (r: Pick<RoundRow, "state" | "result_mask">) =>
  r.state === 1 && r.result_mask === null;

export function needsEval(r: RoundRow, now: number): boolean {
  if (r.state !== 1 && r.state !== 2) return false;
  if (notReady(r)) return false;
  if (r.fingerprint !== fingerprint(r) || r.rules_version !== RULES_VERSION) return true;
  return (
    (r.pending ?? 0) > 0 &&
    (r.evaluated_at ?? 0) < now - PENDING_RETRY_SECS &&
    roundTime(r) > now - PENDING_GIVE_UP_SECS
  );
}

/** Does this round count for progression at all? */
const eligible = (pool: string, owners: number) =>
  PROGRESSION_POOLS.has(pool) &&
  (poolCache.get(pool)?.stake ?? 0) >= MIN_STAKE &&
  owners >= MIN_OWNERS;

const chunk = <T>(xs: readonly T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};
const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

// ---------- small isolate caches (pools never change their legs; seasons rarely change)
let poolCache = new Map<string, { kind: number; stake: number; assets: CallAsset[] }>();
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
      .prepare(
        `SELECT address, kind, stake, legs FROM pools WHERE address IN (${marks(part.length)})`,
      )
      .bind(...part)
      .all<{ address: string; kind: number; stake: number; legs: string }>();
    for (const p of rows.results) {
      const legs = JSON.parse(p.legs) as { kind: number; a: number; b: number }[];
      poolCache.set(p.address, {
        kind: p.kind,
        stake: p.stake,
        assets: legs.map((l) => legAsset(l, p.kind)),
      });
    }
  }
  return poolCache;
}

/**
 * Any vault mode other than classic counts for "play a special vault". There's no mode
 * registry in D1 yet, so every pool is classic; pass the index here once it lands.
 */
export const isSpecialPool = (pool: string): boolean => modeForPool(pool) !== DEFAULT_MODE;

export interface Dirty {
  /** Rounds to evaluate, in order: the last 6 hours first, then the crawl page oldest first. */
  rounds: RoundRow[];
  /** The crawl page as read (oldest first) and the cursor it started from. */
  page: RoundRow[];
  cursor: [number, string] | null;
}

/** Rounds that need folding: recent ones every tick, plus one crawl page over all rounds. */
export async function findDirtyRounds(db: D1Database, now: number): Promise<Dirty> {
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
  const page = await db
    .prepare(
      `SELECT ${ROUND_COLS} FROM rounds r LEFT JOIN progression_rounds p ON p.round = r.address
       ${cursor ? "WHERE (r.lock_ts, r.address) > (?, ?)" : "WHERE r.lock_ts IS NOT NULL"}
       ORDER BY r.lock_ts, r.address LIMIT ${CRAWL_PAGE}`,
    )
    .bind(...(cursor ?? []))
    .all<RoundRow>();
  const byTime = (a: RoundRow, b: RoundRow) =>
    compareKey([roundTime(a), a.address], [roundTime(b), b.address]);
  const live = recent.results.filter((r) => needsEval(r, now)).sort(byTime);
  const liveSet = new Set(live.map((r) => r.address));
  const old = page.results.filter((r) => !liveSet.has(r.address) && needsEval(r, now));
  return { rounds: [...live, ...old], page: page.results, cursor };
}

/**
 * Where the crawl continues: past every round of the page that is clean or was finished this
 * tick, stopping at the first one still to do. A short page that is all done wraps to the start.
 */
export function nextCursor(
  d: Dirty,
  done: ReadonlySet<string>,
  now: number,
): [number, string] | null {
  let cursor = d.cursor;
  for (const r of d.page) {
    if (needsEval(r, now) && !done.has(r.address)) return cursor;
    cursor = [r.lock_ts as number, r.address];
  }
  return d.page.length < CRAWL_PAGE ? null : cursor;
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
  // The same few period keys (today, this week, the season) repeat across wallets, so ask for
  // wallets x keys in one query and keep the pairs that were wanted.
  const want = new Set(wanted.map(([w, k]) => `${w}|${k}`));
  const wallets = [...new Set(wanted.map(([w]) => w))];
  const keys = [...new Set(wanted.map(([, k]) => k))];
  const out = new Map<string, PeriodAgg>();
  for (const ks of chunk(keys, PARAMS / 2))
    for (const ws of chunk(wallets, PARAMS - ks.length)) {
      const rows = await db
        .prepare(
          `SELECT wallet, period_key, rounds, tickets, calls, correct, data FROM progression_periods
           WHERE wallet IN (${marks(ws.length)}) AND period_key IN (${marks(ks.length)})`,
        )
        .bind(...ws, ...ks)
        .all<{
          wallet: string;
          period_key: string;
          rounds: number;
          tickets: number;
          calls: number;
          correct: number;
          data: string;
        }>();
      for (const r of rows.results) {
        const id = `${r.wallet}|${r.period_key}`;
        if (want.has(id)) out.set(id, parsePeriod(r));
      }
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
  > & { owners: number };

/** Every counting settled or voided round a wallet has a complete ticket in. */
export async function walletHistory(db: D1Database, wallet: string): Promise<FoldRound[]> {
  const rows = await db
    .prepare(
      `SELECT t.address, t.round, t.owner, t.picks, t.poster, t.entry_slot, t.entry_sig,
              r.pool, r.state, r.result_mask, r.closed_sig, r.closed_at, r.end_ts, r.lock_ts, r.opened_at,
              (SELECT COUNT(DISTINCT o.owner) FROM tickets o
                WHERE o.round = t.round AND o.owner IS NOT NULL AND o.picks IS NOT NULL) AS owners
       FROM tickets t JOIN rounds r ON r.address = t.round
       WHERE t.owner = ? AND t.picks IS NOT NULL AND r.state IN (1, 2)
         AND NOT (r.state = 1 AND r.result_mask IS NULL)`,
    )
    .bind(wallet)
    .all<HistoryRow>();
  await loadPools(
    db,
    rows.results.map((t) => t.pool).filter((p) => PROGRESSION_POOLS.has(p)),
  );
  const counting = rows.results.filter((t) => eligible(t.pool, t.owners));
  const tickets = (await dropLinkedTails(db, counting)) as HistoryRow[];
  const byRound = new Map<string, HistoryRow[]>();
  for (const t of tickets) byRound.set(t.round, [...(byRound.get(t.round) ?? []), t]);
  return [...byRound].map(([round, ts]) =>
    toFoldRound({ ...(ts[0] as HistoryRow), address: round }, ts),
  );
}

/** Most statements one full refold writes per tick. A bigger difference finishes over later ticks. */
export const MAX_FULL_STMTS = 200;

/**
 * Full refold of one wallet from its whole history. Only rows that differ from what is stored
 * become statements. Returns false when the difference is bigger than MAX_FULL_STMTS: the first
 * part is written, the wallet's saved state is not (so the next tick refolds it again and
 * writes the rest, which is safe because every row has a deterministic id).
 */
export async function planFull(
  db: D1Database,
  wallet: string,
  seasons: Season[],
  now: number,
  plan: Plan,
): Promise<boolean> {
  // What's stored now, in one query: a fingerprint of each derived row, plus the quest XP total.
  const [history, stored] = await Promise.all([
    walletHistory(db, wallet),
    db
      .prepare(
        `SELECT 'l' AS k, id AS v, amount || '|' || reason || '|' || COALESCE(signature, '') || '|' || created_at || '|' || rules_version AS x
           FROM xp_ledger WHERE wallet = ?1 AND source != 'quest'
         UNION ALL SELECT 'a', achievement_id, tier || '|' || earned_at || '|' || COALESCE(round, '') || '|' || evidence
           FROM achievements_earned WHERE wallet = ?1
         UNION ALL SELECT 'p', period_key, rounds || '|' || tickets || '|' || calls || '|' || correct || '|' || data
           FROM progression_periods WHERE wallet = ?1
         UNION ALL SELECT 'q', CAST(COALESCE(SUM(amount), 0) AS TEXT), '' FROM xp_ledger
           WHERE wallet = ?1 AND source = 'quest'`,
      )
      .bind(wallet)
      .all<{ k: "l" | "a" | "p" | "q"; v: string; x: string }>(),
  ]);
  const of = (k: string) => new Map(stored.results.filter((r) => r.k === k).map((r) => [r.v, r.x]));
  const have = { l: of("l"), a: of("a"), p: of("p") };
  const res = fold(wallet, emptyState(), history, seasons);
  const keepLedger = new Set(res.ledger.map((e) => e.id));
  const keepAch = new Set(res.achievements.map((a) => a.id));
  const diff: D1PreparedStatement[] = [];
  for (const id of have.l.keys()) {
    if (!keepLedger.has(id)) diff.push(db.prepare("DELETE FROM xp_ledger WHERE id = ?").bind(id));
  }
  for (const id of have.a.keys()) {
    if (!keepAch.has(id))
      diff.push(
        db
          .prepare("DELETE FROM achievements_earned WHERE wallet = ? AND achievement_id = ?")
          .bind(wallet, id),
      );
  }
  for (const key of have.p.keys()) {
    if (!res.periods.has(key))
      diff.push(
        db
          .prepare("DELETE FROM progression_periods WHERE wallet = ? AND period_key = ?")
          .bind(wallet, key),
      );
  }
  for (const e of res.ledger) {
    const mine = `${e.amount}|${e.reason}|${e.signature ?? ""}|${e.createdAt}|${RULES_VERSION}`;
    if (have.l.get(e.id) !== mine) diff.push(insertLedger(db, wallet, e, true));
  }
  for (const a of res.achievements) {
    const mine = `${a.tier}|${a.earnedAt}|${a.round ?? ""}|${JSON.stringify(a.evidence)}`;
    if (have.a.get(a.id) !== mine) diff.push(insertAchievement(db, wallet, a, true));
  }
  for (const [k, p] of res.periods) {
    const r = periodRow(p);
    const mine = `${r.rounds}|${r.tickets}|${r.calls}|${r.correct}|${r.data}`;
    if (have.p.get(k) !== mine) diff.push(upsertPeriod(db, wallet, k, p));
  }
  const quests = Number(stored.results.find((r) => r.k === "q")?.v ?? 0);
  if (diff.length > MAX_FULL_STMTS) {
    plan.stmts.push(...diff.slice(0, MAX_FULL_STMTS));
    return false;
  }
  plan.stmts.push(...diff, upsertProgress(db, wallet, res.state, quests, now));
  return true;
}

/**
 * Wallets whose saved state already holds every ticket the chain data has for them (the same
 * count, over the pools and rounds that count). A full refold of those would change nothing, so
 * a crawl that reaches an old round of such a wallet can skip it. Counts only: a wallet with
 * tails dropped as linked, or any other mismatch, is simply not listed and refolds as before.
 */
async function upToDate(db: D1Database, folded: Map<string, number>): Promise<Set<string>> {
  const out = new Set<string>();
  await loadPools(db, [...PROGRESSION_POOLS]);
  const pools = [...PROGRESSION_POOLS].filter((p) => (poolCache.get(p)?.stake ?? 0) >= MIN_STAKE);
  if (!pools.length) return out;
  for (const ws of chunk([...folded.keys()], PARAMS - pools.length)) {
    const rows = await db
      .prepare(
        `SELECT t.owner, COUNT(*) AS n FROM tickets t JOIN rounds r ON r.address = t.round
         WHERE t.owner IN (${marks(ws.length)}) AND t.picks IS NOT NULL
           AND r.state = 1 AND r.result_mask IS NOT NULL AND r.tickets >= ${MIN_OWNERS}
           AND r.pool IN (${marks(pools.length)})
         GROUP BY t.owner`,
      )
      .bind(...ws, ...pools)
      .all<{ owner: string; n: number }>();
    for (const r of rows.results) if (folded.get(r.owner) === r.n) out.add(r.owner);
  }
  return out;
}

const markRound = (
  db: D1Database,
  r: RoundRow,
  pending: number,
  wip: { fp: string; after: string } | null,
  now: number,
) =>
  db
    .prepare(
      `INSERT INTO progression_rounds (round, tickets_seen, pending, rules_version, fingerprint, wip, evaluated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(round) DO UPDATE SET tickets_seen = excluded.tickets_seen, pending = excluded.pending,
         rules_version = excluded.rules_version, fingerprint = excluded.fingerprint, wip = excluded.wip,
         evaluated_at = excluded.evaluated_at`,
    )
    .bind(
      r.address,
      r.tickets,
      pending,
      RULES_VERSION,
      wip ? null : fingerprint(r),
      wip ? JSON.stringify(wip) : null,
      now,
    );

export interface TickResult {
  rounds: number;
  wallets: number;
  full: number;
  /** Rounds finished this tick (every wallet in them folded). */
  done: Set<string>;
  unlocked: SafecrackEvent[];
}

const parseWip = (r: RoundRow): { fp: string; after: string } | null => {
  if (!r.wip) return null;
  const w = JSON.parse(r.wip) as { fp: string; after: string };
  return w.fp === fingerprint(r) && r.rules_version === RULES_VERSION ? w : null;
};

/** Evaluate the given dirty rounds in order. Exported for tests and the admin rebuild. */
export async function evaluateRounds(
  db: D1Database,
  dirty: RoundRow[],
  now: number,
): Promise<TickResult> {
  const result: TickResult = { rounds: 0, wallets: 0, full: 0, done: new Set(), unlocked: [] };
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
    chosen.map((r) => r.pool).filter((p) => PROGRESSION_POOLS.has(p)),
  );

  // The wallets each round would fold, in order: none for a round that doesn't count, and only
  // those after `wip.after` for a round a previous tick cut short.
  const rounds: { row: RoundRow; wallets: string[]; byWallet: Map<string, TicketRow[]> }[] = [];
  for (const row of chosen) {
    const mine = ticketRows.filter((t) => t.round === row.address && complete(t));
    const owners = new Set(mine.map((t) => t.owner as string));
    const usable = eligible(row.pool, owners.size) ? await dropLinkedTails(db, mine) : [];
    const byWallet = new Map<string, TicketRow[]>();
    for (const t of usable)
      byWallet.set(t.owner as string, [...(byWallet.get(t.owner as string) ?? []), t]);
    const after = parseWip(row)?.after;
    const wallets = [...byWallet.keys()].sort().filter((w) => after === undefined || w > after);
    rounds.push({ row, wallets, byWallet });
  }

  // Saved state for the first MAX_WALLETS wallets in pair order (no tick can use more).
  const candidates: string[] = [];
  for (const r of rounds)
    for (const w of r.wallets)
      if (!candidates.includes(w) && candidates.length < MAX_WALLETS) candidates.push(w);
  const saved = new Map<string, ProgressRow>();
  if (candidates.length) {
    const rows = await db
      .prepare(
        `SELECT wallet, xp_quests, rules_version, state FROM player_progress WHERE wallet IN (${marks(candidates.length)})`,
      )
      .bind(...candidates)
      .all<ProgressRow>();
    for (const r of rows.results) saved.set(r.wallet, r);
  }
  const states = new Map<string, FoldState>();
  const stateOf = (w: string) => {
    let st = states.get(w);
    if (!st) {
      const row = saved.get(w);
      st = row ? (JSON.parse(row.state) as FoldState) : emptyState();
      states.set(w, st);
    }
    return st;
  };

  // Take pairs strictly in order until a budget would be passed. A wallet refolds in full when
  // its rules are old or a round comes at or before what it has already folded.
  const mode = new Map<string, "inc" | "full">();
  const lastKey = new Map<string, [number, string] | null>();
  // A wallet whose saved state already holds all its tickets needs nothing for a round it never
  // folded as such (an old round the crawl reaches late): count it done without a refold.
  const fresh = (r: RoundRow) => r.evaluated_at === null || parseWip(r) !== null;
  const folded = new Map<string, number>();
  for (const r of rounds) {
    if (!fresh(r.row)) continue;
    const key: [number, string] = [roundTime(r.row), r.row.address];
    for (const w of r.wallets) {
      const row = saved.get(w);
      const st = row && stateOf(w);
      if (row && st && row.rules_version === RULES_VERSION && st.v === RULES_VERSION)
        if (st.last && compareKey(key, st.last) <= 0 && folded.size < MAX_WALLETS)
          folded.set(w, st.tickets);
    }
  }
  const same = folded.size ? await upToDate(db, folded) : new Set<string>();
  const taken: { row: RoundRow; wallets: string[] }[] = [];
  let full = 0;
  let stop = false;
  for (const r of rounds) {
    const got: string[] = [];
    const key: [number, string] = [roundTime(r.row), r.row.address];
    for (const w of r.wallets) {
      const cur = mode.get(w);
      if (cur === "full") {
        got.push(w);
        continue;
      }
      const row = saved.get(w);
      const st = stateOf(w);
      const last = lastKey.has(w) ? (lastKey.get(w) ?? null) : st.last;
      const needsFull =
        (row !== undefined && (row.rules_version !== RULES_VERSION || st.v !== RULES_VERSION)) ||
        (last !== null && compareKey(key, last) <= 0);
      if (needsFull && same.has(w) && fresh(r.row)) {
        got.push(w);
        continue;
      }
      if (cur === undefined && mode.size >= MAX_WALLETS) stop = true;
      else if (needsFull && full >= MAX_FULL) stop = true;
      if (stop) break;
      if (needsFull) {
        mode.set(w, "full");
        full++;
      } else {
        mode.set(w, "inc");
        lastKey.set(w, key);
      }
      got.push(w);
    }
    taken.push({ row: r.row, wallets: got });
    if (stop) break;
  }

  const plan: Plan = { stmts: [], achievementStmts: [] };
  const seasons = mode.size ? await loadSeasons(db, now) : [];
  // Full refolds first: one that can't finish this tick (a heavy wallet) cuts the tick short at
  // its first pair, so its round stays part done and the next tick takes it up again.
  const unfinished = new Set<string>();
  for (const [w, m] of mode) {
    if (m === "full" && !(await planFull(db, w, seasons, now, plan))) unfinished.add(w);
  }
  if (unfinished.size) {
    const at = taken.findIndex((t) => t.wallets.some((w) => unfinished.has(w)));
    const cut = taken[at] as (typeof taken)[number];
    cut.wallets = cut.wallets.slice(
      0,
      cut.wallets.findIndex((w) => unfinished.has(w)),
    );
    taken.length = at + 1;
  }
  const incremental: { wallet: string; state: FoldState; xpQuests: number; rounds: FoldRound[] }[] =
    [];
  for (const [w, m] of mode) {
    if (m !== "inc") continue;
    incremental.push({
      wallet: w,
      state: stateOf(w),
      xpQuests: saved.get(w)?.xp_quests ?? 0,
      rounds: taken
        .filter((t) => t.wallets.includes(w))
        .map((t) => {
          const r = rounds.find((x) => x.row.address === t.row.address);
          return toFoldRound(t.row, r?.byWallet.get(w) ?? []);
        }),
    });
  }
  const active = incremental.filter((i) => i.rounds.length);
  if (active.length) await planIncremental(db, active, seasons, now, plan);

  for (const t of taken) {
    const r = rounds.find((x) => x.row.address === t.row.address) as (typeof rounds)[number];
    const finished = t.wallets.length === r.wallets.length;
    // Cut short with nothing done this tick: leave the round as it is.
    if (!finished && !t.wallets.length) continue;
    const pending = ticketRows.filter((x) => x.round === t.row.address && !complete(x)).length;
    const wip = finished ? null : { fp: fingerprint(t.row), after: t.wallets.at(-1) as string };
    plan.stmts.push(markRound(db, t.row, pending, wip, now));
    if (finished) result.done.add(t.row.address);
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
  result.rounds = taken.filter((t) => t.wallets.length || result.done.has(t.row.address)).length;
  result.wallets = mode.size;
  result.full = full;
  return result;
}

/** Send unlock events, retrying once; a lost one only costs a notification, never XP. */
async function sendUnlocked(env: Env, events: SafecrackEvent[]) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await env.EVENTS.send({ events });
      return;
    } catch (err) {
      log("warn", "progression.unlock_send_failed", { attempt, err: String(err) });
    }
  }
}

/** One cron tick. */
export async function progressionTick(env: Env, scheduledTime: number): Promise<TickResult | null> {
  if (env.FEATURE_PROGRESSION !== "on") return null;
  const now = Math.floor(scheduledTime / 1000);
  const db = env.DB;
  const dirty = await findDirtyRounds(db, now);
  const res = await evaluateRounds(db, dirty.rounds, now);
  // The completed rounds are already recorded together. Send before the optional crawl cursor.
  if (res.unlocked.length) await sendUnlocked(env, res.unlocked);
  const next = nextCursor(dirty, res.done, now);
  if (JSON.stringify(next) !== JSON.stringify(dirty.cursor)) {
    await db
      .prepare(
        `INSERT INTO progression_cursor (name, value, updated_at) VALUES ('crawl', ?, ?)
         ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(next ? JSON.stringify(next) : null, now)
      .run();
  }
  if (res.rounds)
    log("info", "progression.tick", { rounds: res.rounds, wallets: res.wallets, full: res.full });
  return res;
}
