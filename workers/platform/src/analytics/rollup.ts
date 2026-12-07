// The analytics rollup (ADR 0027). One `step()` is one cron tick of work, at most MAX_CALLS D1
// calls and no outside requests, in this order:
//   1. ingest   page through `tickets` by entry time and record who played on which day;
//   2. daily    (once ingest has caught up, hourly) recompute the last few UTC days of metrics, and
//               freeze older days one chunk per tick until the history is filled in;
//   3. slow     (once a UTC day) rewrite cohorts, retention, the sign-up funnel and churn.
// Every pass computes values from source rows (never increments), writes only the rows that
// changed, and moves its cursor in the same batch as its rows, so a failed write is retried from
// the same place and a second run changes nothing. Rebuild = clear the tables, run until idle.
import {
  ANALYTICS_MIN_CELL,
  AI_COUNTERS,
  CHURN_DAYS,
  COHORT_WEEKS,
  DAILY_METRICS,
  dayKey,
  SLOW_METRICS,
  VAULT_SIZE_BUCKETS,
} from "@safecrack/shared";
import { cellDims } from "./cells";
import { addDays, dayStart, mondayOf } from "./days";
import { addRow, diffRows, type Row } from "./rows";

/** The most D1 calls (a batch is one) a step spends. The cron job states it again in jobs.ts. */
export const MAX_CALLS = 6;
/** Tickets read per ingest page. */
export const INGEST_PAGE = 300;
/** Days frozen per tick while history is being filled in. */
export const CHUNK_DAYS = 14;
/** Days at the end of the range that are always recomputed (late entries land here). */
export const WINDOW_DAYS = 3;
/** Rows in one multi-row INSERT: 45 rows × 2 binds stays under D1's 100 bound parameters. */
const INSERT_ROWS = 45;
/** Minimum seconds between two daily passes in the hourly rhythm. */
const DAILY_EVERY_SECS = 50 * 60;
/** The ingest cursor goes back this far once a day, to pick up entries the indexer filled in late. */
const REWIND_SECS = 2 * 86_400;
const REWIND_AFTER_HOUR = 2;

/** Metrics the daily pass owns (the assistant's counters share the table and are never touched). */
const PASS_DAILY = DAILY_METRICS.filter((m) => !(AI_COUNTERS as readonly string[]).includes(m));

interface IngestState {
  at: number;
  addr: string;
  rewound: string;
}
interface DailyState {
  /** Days before this one are final. null: nothing computed yet. */
  frozen: string | null;
  ranAt: number;
}
interface SlowState {
  day: string;
}
interface State {
  ingest: IngestState;
  daily: DailyState;
  slow: SlowState;
}

export interface StepResult {
  phases: string[];
  calls: number;
  scanned: number;
  written: number;
  deleted: number;
  /** More work waits for the next tick (a full ingest page, history to freeze, the slow pass). */
  pending: boolean;
}

export interface StepOptions {
  /** Unix seconds of the tick. */
  now: number;
  pageSize?: number;
  chunkDays?: number;
}

type Stmt = D1PreparedStatement;
type Rows = Record<string, unknown>[];
const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0)) || 0;
const str = (v: unknown): string => (v == null ? "" : String(v));

class Calls {
  n = 0;
  constructor(private readonly db: D1Database) {}
  private spend() {
    if (this.n >= MAX_CALLS) throw new Error("analytics: D1 call cap reached");
    this.n++;
  }
  all(stmt: Stmt) {
    this.spend();
    return stmt.all<Record<string, unknown>>().then((r) => r.results ?? []);
  }
  /** One result set per statement; a missing set reads as no rows. */
  async batch(stmts: Stmt[]): Promise<Rows[]> {
    this.spend();
    const sets = await this.db.batch<Record<string, unknown>>(stmts);
    return sets.map((r) => r.results ?? []);
  }
}

const EMPTY_STATE = (): State => ({
  ingest: { at: 0, addr: "", rewound: "" },
  daily: { frozen: null, ranAt: 0 },
  slow: { day: "" },
});

async function readState(c: Calls, db: D1Database): Promise<State> {
  const rows = await c.all(db.prepare("SELECT name, value FROM analytics_state"));
  const s = EMPTY_STATE();
  for (const r of rows) {
    try {
      const v = JSON.parse(str(r.value));
      if (r.name === "ingest") s.ingest = { ...s.ingest, ...v };
      else if (r.name === "daily") s.daily = { ...s.daily, ...v };
      else if (r.name === "slow") s.slow = { ...s.slow, ...v };
    } catch {
      /* a damaged row reads as the default: the pass starts that part again */
    }
  }
  return s;
}

const putState = (db: D1Database, name: string, value: unknown, now: number): Stmt =>
  db
    .prepare(
      `INSERT INTO analytics_state (name, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(name, JSON.stringify(value), now);

function writeRows(db: D1Database, upserts: Row[], deletes: Row[]): Stmt[] {
  const out: Stmt[] = [];
  for (const r of upserts) {
    out.push(
      db
        .prepare(
          `INSERT INTO analytics_daily (day, metric, dim, value) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT (day, metric, dim) DO UPDATE SET value = excluded.value WHERE value <> excluded.value`,
        )
        .bind(r.day, r.metric, r.dim, r.value),
    );
  }
  for (const r of deletes) {
    out.push(
      db
        .prepare("DELETE FROM analytics_daily WHERE day = ?1 AND metric = ?2 AND dim = ?3")
        .bind(r.day, r.metric, r.dim),
    );
  }
  return out;
}

const placeholders = (n: number) => Array.from({ length: n }, (_, i) => `?${i + 1}`).join(",");

// ---------------------------------------------------------------------------------------------
// Pass 1: ingest

interface TicketRow {
  address: string;
  owner: string;
  entry_at: number;
}

/** Wallet-days and first/last days from one page of tickets, as write statements. Pure of D1. */
export function ingestStatements(db: D1Database, tickets: readonly TicketRow[]): Stmt[] {
  const pairs = new Set<string>();
  const range = new Map<string, { first: string; last: string }>();
  for (const t of tickets) {
    const day = dayKey(num(t.entry_at));
    pairs.add(`${t.owner}\u0000${day}`);
    const r = range.get(t.owner);
    if (!r) range.set(t.owner, { first: day, last: day });
    else {
      if (day < r.first) r.first = day;
      if (day > r.last) r.last = day;
    }
  }
  const out: Stmt[] = [];
  const list = [...pairs].map((p) => p.split("\u0000") as [string, string]);
  for (let i = 0; i < list.length; i += INSERT_ROWS) {
    const chunk = list.slice(i, i + INSERT_ROWS);
    out.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO analytics_player_days (wallet, day) VALUES ${chunk.map(() => "(?, ?)").join(",")}`,
        )
        .bind(...chunk.flat()),
    );
  }
  const wallets = [...range.entries()];
  for (let i = 0; i < wallets.length; i += INSERT_ROWS) {
    const chunk = wallets.slice(i, i + INSERT_ROWS);
    out.push(
      db
        .prepare(
          `INSERT INTO analytics_players (wallet, first_day, last_day)
           VALUES ${chunk.map(() => "(?, ?, ?)").join(",")}
           ON CONFLICT (wallet) DO UPDATE SET
             first_day = MIN(first_day, excluded.first_day),
             last_day = MAX(last_day, excluded.last_day)
           WHERE excluded.first_day < first_day OR excluded.last_day > last_day`,
        )
        .bind(...chunk.flatMap(([w, r]) => [w, r.first, r.last])),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Pass 2: daily metrics

interface DailyInputs {
  dau: Record<string, unknown>[];
  fresh: Record<string, unknown>[];
  wau: Record<string, unknown>[];
  mau: Record<string, unknown>[];
  modes: Record<string, unknown>[];
  vaults: Record<string, unknown>[];
  crowd: Record<string, unknown>[];
  joins: Record<string, unknown>[];
  posts: Record<string, unknown>[];
}

const ROLLING = (days: number) => `WITH RECURSIVE ds(day) AS (
    SELECT ?1 UNION ALL SELECT date(day, '+1 day') FROM ds WHERE day < ?2)
  SELECT ds.day AS day, COUNT(DISTINCT p.wallet) AS n
  FROM ds JOIN analytics_player_days p ON p.day BETWEEN date(ds.day, '-${days - 1} days') AND ds.day
  GROUP BY ds.day`;

export function dailyQueries(db: D1Database, lo: string, hi: string, now: number): Stmt[] {
  const loTs = dayStart(lo);
  const hiTs = Math.min(dayStart(addDays(hi, 1)), now + 1);
  const min = ANALYTICS_MIN_CELL;
  return [
    db
      .prepare(
        "SELECT day, COUNT(*) AS n FROM analytics_player_days WHERE day BETWEEN ?1 AND ?2 GROUP BY day",
      )
      .bind(lo, hi),
    db
      .prepare(
        "SELECT first_day AS day, COUNT(*) AS n FROM analytics_players WHERE first_day BETWEEN ?1 AND ?2 GROUP BY first_day",
      )
      .bind(lo, hi),
    db.prepare(ROLLING(7)).bind(lo, hi),
    db.prepare(ROLLING(30)).bind(lo, hi),
    db
      .prepare(
        `SELECT date(t.entry_at, 'unixepoch') AS day, COALESCE(vm.mode, 'classic') AS mode,
                COUNT(*) AS tickets, COUNT(DISTINCT t.owner) AS players
         FROM tickets t LEFT JOIN vault_modes vm ON vm.pool = t.pool
         WHERE t.entry_at >= ?1 AND t.entry_at < ?2 AND t.owner IS NOT NULL
         GROUP BY day, mode`,
      )
      .bind(loTs, hiTs),
    db
      .prepare(
        `SELECT date(lock_ts, 'unixepoch') AS day,
                CASE WHEN tickets < 5 THEN '1-4' WHEN tickets < 10 THEN '5-9'
                     WHEN tickets < 25 THEN '10-24' ELSE '25+' END AS bucket,
                COUNT(*) AS n
         FROM rounds WHERE lock_ts >= ?1 AND lock_ts < ?2 AND tickets > 0
         GROUP BY day, bucket`,
      )
      .bind(loTs, hiTs),
    db
      .prepare(
        `SELECT rc.day AS day, COUNT(DISTINCT rc.round) AS rounds,
                SUM(rc.tickets) AS calls, SUM(CAST(j.value AS INTEGER)) AS yes,
                SUM((rc.consensus_mask >> j.key) & 1) AS consensus,
                SUM((rc.decided_mask >> j.key) & 1) AS decided,
                SUM(CASE WHEN j.key = 0 AND rc.state = 1 AND rc.majority_right IS NOT NULL
                         THEN rc.majority_right ELSE 0 END) AS majority_right,
                SUM(CASE WHEN rc.state = 1 AND rc.majority_right IS NOT NULL
                         THEN (rc.decided_mask >> j.key) & 1 ELSE 0 END) AS decided_settled
         FROM round_crowd rc, json_each(rc.yes) j
         WHERE rc.day BETWEEN ?1 AND ?2 AND rc.lock_ts <= ?3 AND rc.tickets >= ${min} AND rc.state IN (0, 1)
         GROUP BY rc.day`,
      )
      .bind(lo, hi, now),
    db
      .prepare(
        `SELECT date(cm.joined_at, 'unixepoch') AS day, cm.community_id AS id,
                (c.visibility = 'public' AND c.archived_at IS NULL AND c.removed_at IS NULL) AS pub,
                COUNT(*) AS n, COUNT(*) AS players
         FROM community_members cm JOIN communities c ON c.id = cm.community_id
         WHERE cm.joined_at >= ?1 AND cm.joined_at < ?2 AND cm.status = 'active'
         GROUP BY day, cm.community_id`,
      )
      .bind(loTs, hiTs),
    db
      .prepare(
        `SELECT date(p.created_at, 'unixepoch') AS day, p.scope_kind AS kind, p.scope_id AS id,
                (c.visibility = 'public' AND c.archived_at IS NULL AND c.removed_at IS NULL) AS pub,
                COUNT(*) AS n, COUNT(DISTINCT p.author) AS players
         FROM posts p LEFT JOIN communities c ON p.scope_kind = 'community' AND c.id = p.scope_id
         WHERE p.created_at >= ?1 AND p.created_at < ?2
           AND p.deleted_at IS NULL AND p.removed_at IS NULL AND p.held = 0
         GROUP BY day, p.scope_kind, p.scope_id`,
      )
      .bind(loTs, hiTs),
  ];
}

/** All daily rows for [lo, hi] from the query results. Pure: the unit tests call it directly. */
export function buildDailyRows(r: DailyInputs, lo: string, hi: string): Map<string, Row> {
  const rows = new Map<string, Row>();
  const inRange = (d: string) => d >= lo && d <= hi;

  const dau = new Map<string, number>();
  const fresh = new Map<string, number>();
  for (const x of r.dau) dau.set(str(x.day), num(x.n));
  for (const x of r.fresh) fresh.set(str(x.day), num(x.n));
  for (const [day, n] of dau) {
    addRow(rows, day, "dau", "", n);
    addRow(rows, day, "new_players", "", fresh.get(day) ?? 0);
    addRow(rows, day, "returning_players", "", n - (fresh.get(day) ?? 0));
  }
  // A new player on a day nobody else played still has a dau row (they played), so no gaps here.
  for (const x of r.wau) addRow(rows, str(x.day), "wau", "", num(x.n));
  for (const x of r.mau) addRow(rows, str(x.day), "mau", "", num(x.n));

  // Tickets and players per mode: per day, cells under 5 players are merged.
  const byDay = new Map<string, Record<string, unknown>[]>();
  for (const x of r.modes) {
    const d = str(x.day);
    if (!inRange(d)) continue;
    addRow(rows, d, "tickets", "", num(x.tickets));
    (byDay.get(d) ?? byDay.set(d, []).get(d)!).push(x);
  }
  for (const [day, list] of byDay) {
    const dims = cellDims(list.map((x) => ({ key: str(x.mode), players: num(x.players) })));
    for (const x of list) {
      const dim = dims.get(str(x.mode));
      if (!dim) continue;
      addRow(rows, day, "tickets_by_mode", dim, num(x.tickets));
      addRow(rows, day, "players_by_mode", dim, num(x.players));
    }
  }

  for (const x of r.vaults) {
    const d = str(x.day);
    if (!inRange(d)) continue;
    if (!(VAULT_SIZE_BUCKETS as readonly string[]).includes(str(x.bucket))) continue;
    addRow(rows, d, "vaults", "", num(x.n));
    addRow(rows, d, "vaults_by_size", str(x.bucket), num(x.n));
  }

  for (const x of r.crowd) {
    const d = str(x.day);
    addRow(rows, d, "crowd_rounds", "", num(x.rounds));
    addRow(rows, d, "crowd_calls", "", num(x.calls));
    addRow(rows, d, "crowd_yes", "", num(x.yes));
    addRow(rows, d, "crowd_consensus_legs", "", num(x.consensus));
    addRow(rows, d, "crowd_decided_legs", "", num(x.decided));
    addRow(rows, d, "crowd_majority_right", "", num(x.majority_right));
    addRow(rows, d, "crowd_decided_settled", "", num(x.decided_settled));
  }

  // Communities: only public, live ones keep their own id, and only with enough players that day.
  const joinsByDay = new Map<string, Record<string, unknown>[]>();
  for (const x of r.joins) {
    const d = str(x.day);
    if (inRange(d)) (joinsByDay.get(d) ?? joinsByDay.set(d, []).get(d)!).push(x);
  }
  for (const [day, list] of joinsByDay) {
    const dims = cellDims(
      list.map((x) => ({ key: str(x.id), players: num(x.pub) ? num(x.players) : 0 })),
    );
    for (const x of list) {
      const dim = dims.get(str(x.id));
      if (dim) addRow(rows, day, "community_joins", dim, num(x.n));
    }
  }
  const postsByDay = new Map<string, Record<string, unknown>[]>();
  for (const x of r.posts) {
    const d = str(x.day);
    if (!inRange(d)) continue;
    if (str(x.kind) === "community") (postsByDay.get(d) ?? postsByDay.set(d, []).get(d)!).push(x);
    else addRow(rows, d, "public_posts", "", num(x.n));
  }
  for (const [day, list] of postsByDay) {
    const dims = cellDims(
      list.map((x) => ({ key: str(x.id), players: num(x.pub) ? num(x.players) : 0 })),
    );
    for (const x of list) {
      const dim = dims.get(str(x.id));
      if (dim) addRow(rows, day, "community_posts", dim, num(x.n));
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Pass 3: slow family

interface SlowInputs {
  retention: Record<string, unknown>[];
  funnel: Record<string, unknown>[];
  churn: Record<string, unknown>[];
}

export function slowQueries(db: D1Database, today: string): Stmt[] {
  const fromWeek = addDays(mondayOf(today), -7 * (COHORT_WEEKS - 1));
  const fromTs = dayStart(fromWeek);
  const ret = (n: number) => `
    SUM(CASE WHEN date(p.first_day, '+${n} days') < ?1 THEN 1 ELSE 0 END) AS b${n},
    SUM(CASE WHEN date(p.first_day, '+${n} days') < ?1 AND EXISTS (
      SELECT 1 FROM analytics_player_days d WHERE d.wallet = p.wallet AND d.day = date(p.first_day, '+${n} days')
    ) THEN 1 ELSE 0 END) AS r${n}`;
  return [
    db
      .prepare(
        `SELECT date(p.first_day, '-6 days', 'weekday 1') AS week, COUNT(*) AS size, ${ret(1)}, ${ret(7)}, ${ret(30)}
         FROM analytics_players p WHERE p.first_day >= ?2 GROUP BY week`,
      )
      .bind(today, fromWeek),
    db
      .prepare(
        `SELECT date(date(pl.created_at, 'unixepoch'), '-6 days', 'weekday 1') AS week,
                COUNT(*) AS signed,
                SUM(CASE WHEN ap.wallet IS NOT NULL THEN 1 ELSE 0 END) AS first_ticket,
                SUM(CASE WHEN ap.wallet IS NOT NULL
                         THEN MAX(0, CAST(julianday(ap.first_day) - julianday(date(pl.created_at, 'unixepoch')) AS INTEGER))
                         ELSE 0 END) AS first_ticket_days,
                SUM(CASE WHEN (SELECT COUNT(*) FROM analytics_player_days d WHERE d.wallet = pl.wallet) >= 2 THEN 1 ELSE 0 END) AS second_day,
                SUM(CASE WHEN (SELECT COUNT(*) FROM analytics_player_days d WHERE d.wallet = pl.wallet) >= 3 THEN 1 ELSE 0 END) AS regular
         FROM players pl LEFT JOIN analytics_players ap ON ap.wallet = pl.wallet
         WHERE pl.created_at >= ?1 GROUP BY week`,
      )
      .bind(fromTs),
    db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN last_day > date(?1, '-${CHURN_DAYS} days') THEN 1 ELSE 0 END) AS active,
                SUM(CASE WHEN last_day <= date(?1, '-${CHURN_DAYS} days') THEN 1 ELSE 0 END) AS churned
         FROM analytics_players`,
      )
      .bind(today),
  ];
}

/** Slow rows. Cohort weeks with under 5 players are merged under day "other". Pure. */
export function buildSlowRows(r: SlowInputs, today: string): Map<string, Row> {
  const rows = new Map<string, Row>();

  const cohorts = r.retention.map((x) => ({ x, key: str(x.week), players: num(x.size) }));
  const rdims = cellDims(cohorts.map((c) => ({ key: c.key, players: c.players })));
  for (const { x, key } of cohorts) {
    const day = rdims.get(key);
    if (!day) continue;
    addRow(rows, day, "cohort_size", "", num(x.size));
    for (const n of [1, 7, 30]) {
      addRow(rows, day, `ret_d${n}`, "", num(x[`r${n}`]));
      addRow(rows, day, `ret_d${n}_base`, "", num(x[`b${n}`]));
    }
  }

  const weeks = r.funnel.map((x) => ({ x, key: str(x.week), players: num(x.signed) }));
  const fdims = cellDims(weeks.map((c) => ({ key: c.key, players: c.players })));
  for (const { x, key } of weeks) {
    const day = fdims.get(key);
    if (!day) continue;
    addRow(rows, day, "fn_signed_in", "", num(x.signed));
    addRow(rows, day, "fn_first_ticket", "", num(x.first_ticket));
    addRow(rows, day, "fn_first_ticket_days", "", num(x.first_ticket_days));
    addRow(rows, day, "fn_second_day", "", num(x.second_day));
    addRow(rows, day, "fn_regular", "", num(x.regular));
  }

  const c = r.churn[0];
  if (c) {
    addRow(rows, today, "churn_total", "", num(c.total));
    addRow(rows, today, "churn_active", "", num(c.active));
    addRow(rows, today, "churn_churned", "", num(c.churned));
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------
// The tick

export async function analyticsStep(db: D1Database, opts: StepOptions): Promise<StepResult> {
  const { now } = opts;
  const pageSize = opts.pageSize ?? INGEST_PAGE;
  const chunk = opts.chunkDays ?? CHUNK_DAYS;
  const today = dayKey(now);
  const c = new Calls(db);
  const result: StepResult = {
    phases: [],
    calls: 0,
    scanned: 0,
    written: 0,
    deleted: 0,
    pending: false,
  };
  const done = () => {
    result.calls = c.n;
    return result;
  };

  const state = await readState(c, db);
  // Once a day, after 02:00 UTC, go back two days so entries the indexer filled in late are seen.
  let rewound = false;
  if (state.ingest.rewound !== today && new Date(now * 1000).getUTCHours() >= REWIND_AFTER_HOUR) {
    if (state.ingest.at > 0) {
      state.ingest.at = Math.max(0, state.ingest.at - REWIND_SECS);
      state.ingest.addr = "";
    }
    state.ingest.rewound = today;
    rewound = true;
  }

  // 1. ingest
  const page = await c.all(
    db
      .prepare(
        `SELECT address, owner, entry_at FROM tickets
         WHERE owner IS NOT NULL AND entry_at IS NOT NULL AND (entry_at, address) > (?1, ?2)
         ORDER BY entry_at, address LIMIT ?3`,
      )
      .bind(state.ingest.at, state.ingest.addr, pageSize),
  );
  result.phases.push("ingest");
  result.scanned = page.length;
  const last = page[page.length - 1];
  const next: IngestState = last
    ? { ...state.ingest, at: num(last.entry_at), addr: str(last.address) }
    : state.ingest;
  // The cursor row only needs writing when it moved or the rewind day changed.
  if (last || rewound) {
    await c.batch([
      ...ingestStatements(
        db,
        page.map((t) => ({
          address: str(t.address),
          owner: str(t.owner),
          entry_at: num(t.entry_at),
        })),
      ),
      putState(db, "ingest", next, now),
    ]);
  }
  if (page.length === pageSize) {
    result.pending = true;
    return done();
  }

  // 2. daily
  const winLo = addDays(today, -(WINDOW_DAYS - 1));
  const dailyDue =
    state.daily.frozen === null ||
    state.daily.frozen < winLo ||
    now - state.daily.ranAt >= DAILY_EVERY_SECS;
  if (dailyDue) {
    let frozen = state.daily.frozen;
    const frozenOld = frozen;
    if (frozen === null) {
      const first = await c.all(db.prepare("SELECT MIN(day) AS day FROM analytics_player_days"));
      frozen = str(first[0]?.day) || winLo;
    }
    const lo = frozen < winLo ? frozen : winLo;
    const hi =
      lo < winLo ? (addDays(lo, chunk - 1) < today ? addDays(lo, chunk - 1) : today) : today;
    const frozenNext = hi < winLo ? addDays(hi, 1) : winLo;
    const resultSets = await c.batch([
      ...dailyQueries(db, lo, hi, now),
      db
        .prepare(
          `SELECT day, metric, dim, value FROM analytics_daily
           WHERE day BETWEEN ?1 AND ?2 AND metric IN (${PASS_DAILY.map((_, i) => `?${i + 3}`).join(",")})`,
        )
        .bind(lo, hi, ...PASS_DAILY),
    ]);
    const inputs: DailyInputs = {
      dau: resultSets[0] ?? [],
      fresh: resultSets[1] ?? [],
      wau: resultSets[2] ?? [],
      mau: resultSets[3] ?? [],
      modes: resultSets[4] ?? [],
      vaults: resultSets[5] ?? [],
      crowd: resultSets[6] ?? [],
      joins: resultSets[7] ?? [],
      posts: resultSets[8] ?? [],
    };
    const existing = (resultSets[9] ?? []).map((x) => ({
      day: str(x.day),
      metric: str(x.metric),
      dim: str(x.dim),
      value: num(x.value),
    }));
    const { upserts, deletes } = diffRows(existing, buildDailyRows(inputs, lo, hi));
    const daily: DailyState = {
      frozen: frozenOld && frozenOld > frozenNext ? frozenOld : frozenNext,
      ranAt: now,
    };
    await c.batch([...writeRows(db, upserts, deletes), putState(db, "daily", daily, now)]);
    result.phases.push("daily");
    result.written += upserts.length;
    result.deleted += deletes.length;
    result.pending = hi < today || state.slow.day !== today;
    return done();
  }

  // 3. slow
  if (state.slow.day !== today) {
    const sets = await c.batch([
      ...slowQueries(db, today),
      db
        .prepare(
          `SELECT day, metric, dim, value FROM analytics_daily WHERE metric IN (${placeholders(SLOW_METRICS.length)})`,
        )
        .bind(...SLOW_METRICS),
    ]);
    const existing = (sets[3] ?? []).map((x) => ({
      day: str(x.day),
      metric: str(x.metric),
      dim: str(x.dim),
      value: num(x.value),
    }));
    const nextRows = buildSlowRows(
      { retention: sets[0] ?? [], funnel: sets[1] ?? [], churn: sets[2] ?? [] },
      today,
    );
    const { upserts, deletes } = diffRows(existing, nextRows);
    await c.batch([...writeRows(db, upserts, deletes), putState(db, "slow", { day: today }, now)]);
    result.phases.push("slow");
    result.written += upserts.length;
    result.deleted += deletes.length;
  }
  return done();
}

/** True while the next tick should run again soon (the job reads this from the state table). */
export async function hasPendingWork(db: D1Database, now: number): Promise<boolean> {
  const c = new Calls(db);
  const s = await readState(c, db);
  const today = dayKey(now);
  const winLo = addDays(today, -(WINDOW_DAYS - 1));
  return s.daily.frozen === null || s.daily.frozen < winLo || s.slow.day !== today;
}

/** Wipes every rollup table; the next ticks rebuild from the source tables. One batch. */
export async function resetAnalytics(db: D1Database): Promise<void> {
  await db.batch([
    db
      .prepare(
        "DELETE FROM analytics_daily WHERE metric NOT IN (" +
          placeholders(AI_COUNTERS.length) +
          ")",
      )
      .bind(...AI_COUNTERS),
    db.prepare("DELETE FROM analytics_player_days"),
    db.prepare("DELETE FROM analytics_players"),
    db.prepare("DELETE FROM analytics_state"),
  ]);
}
