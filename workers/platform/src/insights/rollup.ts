// Owned by workstream: insights. The `insights.crowd` job: rolls the indexer's rounds and
// tickets up into round_crowd, crowd_buckets and crowd_daily (migrations/0016_insights.sql).
//
// Which rounds to recompute:
// 1. Events: every chain_events row names its round. A rowid cursor walks new events, so a
//    ticket, settle, void or the time-based lock event marks its round dirty.
// 2. Backfill: the first run walks every round once by address, so history that predates the
//    job (or a rebuild) is rolled up without needing events.
// 3. Sweep (every 10 minutes, minute :07, :17, ...): reconcile can fix a round without an event,
//    so open and recent rounds, and rows still missing a lock time or prices, are compared with
//    `rounds` and recomputed when they differ.
// A dirty round is recomputed from its source rows, never incremented, so running the job twice,
// or redoing a chunk after a crash, gives the same rows. Upserts write only when a value changes.
// Cursors move after each chunk is written: a run that dies half-way resumes at that chunk.
// crowd_daily: a day is marked dirty only when a settled round's contribution to it changes (an
// open round's tickets never touch it). Dirty days are saved in the cursor table in the same
// batch as the round rows, and each tick rebuilds at most DAYS_PER_RUN of them in one read batch
// and one write batch, so nothing is lost when a tick runs out of room.
// Vault type comes from vault-modes (`modeForPool`); without its registry every pool is classic.
import { LEGS, legAsset, marketCondition, modeForPool } from "@safecrack/shared";
import {
  type BucketRow,
  bucketsOf,
  dayOf,
  feedAsset,
  majorityScore,
  parseLegs,
  signedMoveBps,
  splitOf,
} from "./crowd";

/** Rounds recomputed per chunk, and per run (keeps one cron tick far under 10 ms CPU). */
export const CHUNK_ROUNDS = 10;
export const RUN_ROUNDS = 20;
const EVENT_PAGE = 200;
/** D1 calls (each a subrequest) one run spends on events, backfill and sweep, on top of reading
 *  the cursors (1) and the day rebuild (2). A 10-round chunk costs up to about 7, so a run stays
 *  near 25 of the 50 subrequests the indexer and every other job share (jobs.ts). */
export const RUN_CALLS = 14;
/** crowd_daily days rebuilt per run (two D1 calls in total, whatever the number). */
export const DAYS_PER_RUN = 8;
/** The sweep looks at rounds that locked in the last 6 hours, plus open ones. */
const SWEEP_RECENT_SECS = 6 * 3600;

const CURSOR_EVENTS = "insights_events";
const CURSOR_BACKFILL = "insights_backfill";
const CURSOR_DAYS = "insights_days";
const BACKFILL_DONE = "~done";

export interface RollupResult {
  rounds: number;
  /** crowd_daily days rebuilt this run, and dirty days left for later runs. */
  days: number;
  daysLeft: number;
  backfillDone: boolean;
}

const marks = (n: number) => new Array(n).fill("?").join(",");

async function readCursors(db: D1Database) {
  const rows = await db
    .prepare("SELECT name, value FROM indexer_cursor WHERE name IN (?, ?, ?)")
    .bind(CURSOR_EVENTS, CURSOR_BACKFILL, CURSOR_DAYS)
    .all<{ name: string; value: string | null }>();
  const m = new Map(rows.results.map((r) => [r.name, r.value]));
  return {
    events: m.get(CURSOR_EVENTS),
    backfill: m.get(CURSOR_BACKFILL),
    days: parseDays(m.get(CURSOR_DAYS)),
  };
}

function parseDays(raw: string | null | undefined): string[] {
  try {
    const v = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((d): d is string => typeof d === "string") : [];
  } catch {
    return [];
  }
}

const putCursor = (db: D1Database, name: string, value: string, now: number) =>
  db
    .prepare(
      `INSERT INTO indexer_cursor (name, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(name, value, now);

/** One cron tick of the job. `now` is unix seconds. */
export async function runCrowdRollup(
  db: D1Database,
  now: number,
  opts: { sweep?: boolean; maxRounds?: number } = {},
): Promise<RollupResult> {
  const max = opts.maxRounds ?? RUN_ROUNDS;
  let done = 0;
  let calls = 0;
  let cur = await readCursors(db);
  // Dirty days, saved with every chunk that adds to them (see the header).
  const days = new Set(cur.days);
  if (cur.events === undefined) {
    // First run (or after a rebuild): events from here on, and every older round by backfill.
    const top = await db
      .prepare("SELECT COALESCE(MAX(rowid), 0) AS id FROM chain_events")
      .first<{ id: number }>();
    await db.batch([
      putCursor(db, CURSOR_EVENTS, String(top?.id ?? 0), now),
      putCursor(db, CURSOR_BACKFILL, "", now),
    ]);
    calls += 2;
    cur = { events: String(top?.id ?? 0), backfill: "", days: cur.days };
  }

  // 1. New events, chunk by chunk.
  let eventsAt = Number(cur.events);
  while (done < max && calls < RUN_CALLS) {
    calls++;
    const evs = await db
      .prepare("SELECT rowid AS id, round FROM chain_events WHERE rowid > ? ORDER BY rowid LIMIT ?")
      .bind(eventsAt, EVENT_PAGE)
      .all<{ id: number; round: string | null }>();
    if (evs.results.length === 0) break;
    const chunk = new Set<string>();
    let upTo = eventsAt;
    for (const e of evs.results) {
      if (e.round && !chunk.has(e.round)) {
        if (chunk.size >= Math.min(CHUNK_ROUNDS, max - done)) break;
        chunk.add(e.round);
      }
      upTo = e.id;
    }
    calls += await recompute(db, [...chunk], now, days, [
      putCursor(db, CURSOR_EVENTS, String(upTo), now),
    ]);
    done += chunk.size;
    eventsAt = upTo;
    if (evs.results.length < EVENT_PAGE && upTo === evs.results[evs.results.length - 1]?.id) break;
  }

  // 2. Backfill: every round once, in address order.
  let backfill = cur.backfill ?? BACKFILL_DONE;
  while (done < max && calls < RUN_CALLS && backfill !== BACKFILL_DONE) {
    calls++;
    const n = Math.min(CHUNK_ROUNDS, max - done);
    const rows = await db
      .prepare("SELECT address FROM rounds WHERE address > ? ORDER BY address LIMIT ?")
      .bind(backfill, n)
      .all<{ address: string }>();
    const list = rows.results.map((r) => r.address);
    backfill = list.length < n ? BACKFILL_DONE : (list[list.length - 1] as string);
    calls += await recompute(db, list, now, days, [putCursor(db, CURSOR_BACKFILL, backfill, now)]);
    done += list.length;
  }

  // 3. Sweep for changes that came without an event.
  if (opts.sweep && done < max && calls < RUN_CALLS) {
    const stale = await sweep(db, now, max - done);
    calls += 1 + (await recompute(db, stale, now, days, []));
    done += stale.length;
  }

  // 4. Rebuild the oldest dirty days; the rest stay saved for the next run.
  const todo = [...days].sort().slice(0, DAYS_PER_RUN);
  if (todo.length) {
    const left = [...days].sort().slice(DAYS_PER_RUN);
    await rollDays(db, todo, now, [putCursor(db, CURSOR_DAYS, JSON.stringify(left), now)]);
  }
  return {
    rounds: done,
    days: todo.length,
    daysLeft: Math.max(0, days.size - todo.length),
    backfillDone: backfill === BACKFILL_DONE,
  };
}

interface SourceRound {
  address: string;
  pool: string;
  round_id: number | null;
  state: number;
  lock_ts: number | null;
  has_result: number;
  result_mask: number | null;
  tickets: number;
  pick_counts: string;
  closed_at: number | null;
}

interface CrowdRow {
  round: string;
  state: number;
  lock_ts: number | null;
  day: string | null;
  tickets: number;
  result_mask: number | null;
  move_bps: string | null;
}

/** Rounds whose rollup no longer matches `rounds` (or still lacks a lock time or prices). */
async function sweep(db: D1Database, now: number, limit: number): Promise<string[]> {
  // Both reads use an index: rounds by (state, lock) and (lock), round_crowd by lock (NULLs).
  // Newest first, so a pile of stuck old rounds can't crowd out the vaults that matter now.
  // `+lock_ts` stops SQLite walking all of rounds_by_lock to save itself this small sort.
  const [src, gaps] = await db.batch<SourceRound | CrowdRow>([
    db
      .prepare(
        `SELECT address, state, lock_ts, has_result, result_mask, tickets FROM rounds
         WHERE state = 0 OR lock_ts >= ? OR lock_ts IS NULL OR lock_ts = 0
         ORDER BY +lock_ts DESC LIMIT 500`,
      )
      .bind(now - SWEEP_RECENT_SECS),
    // Rows rolled up before the indexer knew the lock time, which it knows now.
    db.prepare(
      `SELECT c.round FROM round_crowd c JOIN rounds r ON r.address = c.round
       WHERE c.lock_ts IS NULL AND r.lock_ts > 0 LIMIT 100`,
    ),
  ]);
  const sources = (src?.results ?? []) as SourceRound[];
  const out = new Set(((gaps?.results ?? []) as CrowdRow[]).map((g) => g.round));
  const noPrices: string[] = [];
  for (let i = 0; i < sources.length; i += 90) {
    const part = sources.slice(i, i + 90);
    const rows = await db
      .prepare(
        `SELECT round, state, lock_ts, tickets, result_mask, move_bps FROM round_crowd
         WHERE round IN (${marks(part.length)})`,
      )
      .bind(...part.map((s) => s.address))
      .all<CrowdRow>();
    const have = new Map(rows.results.map((r) => [r.round, r]));
    for (const s of part) {
      const c = have.get(s.address);
      const result = s.has_result ? s.result_mask : null;
      if (
        !c ||
        c.state !== s.state ||
        c.tickets !== s.tickets ||
        (c.lock_ts ?? 0) !== (s.lock_ts ?? 0) ||
        c.result_mask !== result
      ) {
        out.add(s.address);
      } else if (c.state === 1 && c.move_bps === null) {
        noPrices.push(s.address);
      }
    }
  }
  // Settled without prices in the rollup: recompute only once the end prices are there.
  for (let i = 0; i < noPrices.length; i += 90) {
    const part = noPrices.slice(i, i + 90);
    const rows = await db
      .prepare(
        `SELECT DISTINCT round FROM price_snapshots WHERE phase = 1 AND round IN (${marks(part.length)})`,
      )
      .bind(...part)
      .all<{ round: string }>();
    for (const r of rows.results) out.add(r.round);
  }
  return [...out].slice(0, limit);
}

/** Recompute the given rounds and write them together with `extra` (the cursor move). */
async function recompute(
  db: D1Database,
  rounds: string[],
  now: number,
  days: Set<string>,
  extra: D1PreparedStatement[],
): Promise<number> {
  if (rounds.length === 0) {
    if (extra.length) await db.batch(extra);
    return extra.length ? 1 : 0;
  }
  let calls = 1;
  const daysBefore = days.size;
  const m = marks(rounds.length);
  const [srcRes, oldRes, priceRes] = await db.batch([
    db
      .prepare(
        `SELECT address, pool, round_id, state, lock_ts, has_result, result_mask, tickets,
                pick_counts, closed_at
         FROM rounds WHERE address IN (${m})`,
      )
      .bind(...rounds),
    db
      .prepare(
        `SELECT round, pool, mode, state, day, tickets, majority_mask, decided_mask, consensus_mask,
                result_mask, crowd_wrong FROM round_crowd WHERE round IN (${m})`,
      )
      .bind(...rounds),
    db
      .prepare(
        `SELECT round, phase, feed, price, expo FROM price_snapshots WHERE round IN (${m}) ORDER BY feed`,
      )
      .bind(...rounds),
  ]);
  const sources = (srcRes?.results ?? []) as unknown as SourceRound[];
  const before = new Map(
    ((oldRes?.results ?? []) as unknown as DayInput[]).map((o) => [o.round, o] as const),
  );
  const prices = (priceRes?.results ?? []) as unknown as {
    round: string;
    phase: number;
    feed: number;
    price: string;
    expo: number;
  }[];

  // Tickets only for rounds past lock: before lock the live crowd comes from VaultRoom, and
  // a locked round's tickets never change again, so its buckets are written once.
  const locked = sources.filter((s) => s.lock_ts && (s.state !== 0 || s.lock_ts <= now));
  const ticketsBy = new Map<string, { picks: number; entry_at: number | null }[]>();
  if (locked.length) {
    calls++;
    const rows = await db
      .prepare(
        `SELECT round, picks, entry_at FROM tickets
         WHERE entry_sig IS NOT NULL AND round IN (${marks(locked.length)})`,
      )
      .bind(...locked.map((s) => s.address))
      .all<{ round: string; picks: number; entry_at: number | null }>();
    for (const t of rows.results) {
      const list = ticketsBy.get(t.round) ?? [];
      list.push(t);
      ticketsBy.set(t.round, list);
    }
  }

  const stmts: D1PreparedStatement[] = [];
  for (const s of sources) {
    let counts: number[] = [];
    try {
      counts = JSON.parse(s.pick_counts) as number[];
    } catch {}
    const split = splitOf(counts);
    const result = s.has_result && s.result_mask !== null ? s.result_mask : null;
    const score = result === null ? null : majorityScore(split, result);
    const lockTs = s.lock_ts || null;
    const day = dayOf(lockTs);
    const mine = prices.filter((p) => p.round === s.address);
    const moves: (number | null)[] = [];
    for (const p of mine) {
      if (p.phase !== 0) continue;
      moves[p.feed] = signedMoveBps(
        p,
        mine.find((q) => q.phase === 1 && q.feed === p.feed),
      );
    }
    const known = moves.filter((v): v is number => typeof v === "number");
    const moveJson = known.length ? JSON.stringify([...moves].map((v) => v ?? null)) : null;
    const market = marketCondition(
      Object.fromEntries(
        Array.from(moves, (v, feed) => [feedAsset(feed), v == null ? null : Math.abs(v)]),
      ),
    );
    const yes = JSON.stringify(split.yes);
    // crowd_daily needs the old and the new day only if what this round adds to them changed.
    const old = before.get(s.address);
    const adds = dayInput({
      round: s.address,
      pool: s.pool,
      mode: modeForPool(s.pool),
      state: s.state,
      day,
      tickets: split.tickets,
      majority_mask: split.majorityMask,
      decided_mask: split.decidedMask,
      consensus_mask: split.consensusMask,
      result_mask: result,
      crowd_wrong: score === null ? null : score.wrong ? 1 : 0,
    });
    const added = old ? dayInput(old) : null;
    if (added !== adds) {
      if (old?.day && added) days.add(old.day);
      if (day && adds) days.add(day);
    }
    stmts.push(
      db
        .prepare(
          `INSERT INTO round_crowd (round, pool, round_id, mode, state, lock_ts, day, tickets, yes,
             majority_mask, decided_mask, consensus_mask, result_mask, majority_right, crowd_wrong,
             move_bps, market, closed_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(round) DO UPDATE SET
             pool = excluded.pool, round_id = excluded.round_id, mode = excluded.mode,
             state = excluded.state, lock_ts = excluded.lock_ts, day = excluded.day,
             tickets = excluded.tickets, yes = excluded.yes,
             majority_mask = excluded.majority_mask, decided_mask = excluded.decided_mask,
             consensus_mask = excluded.consensus_mask, result_mask = excluded.result_mask,
             majority_right = excluded.majority_right, crowd_wrong = excluded.crowd_wrong,
             move_bps = excluded.move_bps, market = excluded.market,
             closed_at = excluded.closed_at, updated_at = excluded.updated_at
           WHERE round_crowd.state IS NOT excluded.state
              OR round_crowd.lock_ts IS NOT excluded.lock_ts
              OR round_crowd.tickets IS NOT excluded.tickets
              OR round_crowd.yes IS NOT excluded.yes
              OR round_crowd.result_mask IS NOT excluded.result_mask
              OR round_crowd.move_bps IS NOT excluded.move_bps
              OR round_crowd.market IS NOT excluded.market
              OR round_crowd.closed_at IS NOT excluded.closed_at
              OR round_crowd.round_id IS NOT excluded.round_id
              OR round_crowd.pool IS NOT excluded.pool
              OR round_crowd.mode IS NOT excluded.mode`,
        )
        .bind(
          s.address,
          s.pool,
          s.round_id,
          modeForPool(s.pool),
          s.state,
          lockTs,
          day,
          split.tickets,
          yes,
          split.majorityMask,
          split.decidedMask,
          split.consensusMask,
          result,
          score?.right ?? null,
          score === null ? null : score.wrong ? 1 : 0,
          moveJson,
          market,
          s.closed_at,
          now,
        ),
    );
    if (lockTs && locked.includes(s)) {
      stmts.push(
        ...bucketStatements(db, s.address, bucketsOf(lockTs, ticketsBy.get(s.address) ?? [])),
      );
    }
  }
  // Chunks of 50 like the indexer. The dirty days go FIRST: if the run dies after some batches,
  // the days are already saved (an extra dirty day only costs one rebuild), while the event and
  // backfill cursors ride last, after every row they cover. A day can't be lost either way.
  const all = [...stmts, ...extra];
  if (days.size !== daysBefore) {
    all.unshift(putCursor(db, CURSOR_DAYS, JSON.stringify([...days].sort()), now));
  }
  for (let i = 0; i < all.length; i += 50) {
    await db.batch(all.slice(i, i + 50));
    calls++;
  }
  return calls;
}

function bucketStatements(db: D1Database, round: string, rows: BucketRow[]): D1PreparedStatement[] {
  const keep = rows.map((r) => r.bucket);
  const out = [
    keep.length
      ? db
          .prepare(
            `DELETE FROM crowd_buckets WHERE round = ? AND bucket NOT IN (${marks(keep.length)})`,
          )
          .bind(round, ...keep)
      : db.prepare("DELETE FROM crowd_buckets WHERE round = ?").bind(round),
  ];
  for (const r of rows) {
    const yes = JSON.stringify(r.yes);
    out.push(
      db
        .prepare(
          `INSERT INTO crowd_buckets (round, bucket, tickets, yes) VALUES (?, ?, ?, ?)
           ON CONFLICT(round, bucket) DO UPDATE SET tickets = excluded.tickets, yes = excluded.yes
           WHERE crowd_buckets.tickets IS NOT excluded.tickets OR crowd_buckets.yes IS NOT excluded.yes`,
        )
        .bind(round, r.bucket, r.tickets, yes),
    );
  }
  return out;
}

/** The round_crowd fields crowd_daily is built from. */
interface DayInput {
  round: string;
  pool: string;
  mode: string;
  state: number;
  day: string | null;
  tickets: number;
  majority_mask: number;
  decided_mask: number;
  consensus_mask: number;
  result_mask: number | null;
  crowd_wrong: number | null;
}

/** What a round adds to its day's crowd_daily rows, as a comparable string; null = nothing
 *  (open, void, no result or no tickets: the same filter rollDays uses). */
function dayInput(r: DayInput): string | null {
  if (r.state !== 1 || r.result_mask === null || r.tickets <= 0 || !r.day) return null;
  return [
    r.day,
    r.pool,
    r.mode,
    r.tickets,
    r.majority_mask,
    r.decided_mask,
    r.consensus_mask,
    r.result_mask,
    r.crowd_wrong,
  ].join("|");
}

interface DayRound {
  pool: string;
  mode: string;
  tickets: number;
  majority_mask: number;
  decided_mask: number;
  consensus_mask: number;
  result_mask: number;
  crowd_wrong: number;
  legs: string | null;
  kind: number | null;
}

interface DailyAgg {
  rounds: number;
  calls: number;
  right: number;
  consensusCalls: number;
  consensusRight: number;
  ties: number;
  tickets: number;
  perfect: number;
}

/** Rebuild crowd_daily for whole days from round_crowd (at most ~100 rounds a day per pool):
 *  one batch reads every day, one batch writes them all together with `extra` (the days cursor). */
export async function rollDays(
  db: D1Database,
  days: string[],
  now: number,
  extra: D1PreparedStatement[] = [],
): Promise<void> {
  const bit = (m: number, i: number) => ((m >> i) & 1) === 1;
  if (days.length === 0) {
    if (extra.length) await db.batch(extra);
    return;
  }
  const reads = await db.batch<DayRound>(
    days.map((day) =>
      db
        .prepare(
          `SELECT c.pool, c.mode, c.tickets, c.majority_mask, c.decided_mask, c.consensus_mask,
                  c.result_mask, c.crowd_wrong, p.legs, p.kind
           FROM round_crowd c LEFT JOIN pools p ON p.address = c.pool
           WHERE c.day = ? AND c.state = 1 AND c.result_mask IS NOT NULL AND c.tickets > 0`,
        )
        .bind(day),
    ),
  );
  const stmts: D1PreparedStatement[] = [];
  for (const [n, day] of days.entries()) {
    const rows = { results: reads[n]?.results ?? [] };
    const agg = new Map<string, DailyAgg>();
    const get = (asset: string, mode: string) => {
      const k = `${asset}|${mode}`;
      let a = agg.get(k);
      if (!a) {
        a = {
          rounds: 0,
          calls: 0,
          right: 0,
          consensusCalls: 0,
          consensusRight: 0,
          ties: 0,
          tickets: 0,
          perfect: 0,
        };
        agg.set(k, a);
      }
      return a;
    };
    for (const r of rows.results) {
      const legs = parseLegs(r.legs);
      const touched = new Set<DailyAgg>();
      for (let i = 0; i < LEGS; i++) {
        const leg = legs[i];
        if (!leg) continue;
        for (const a of [get(legAsset(leg, r.kind ?? 0), r.mode), get("ALL", r.mode)]) {
          touched.add(a);
          if (!bit(r.decided_mask, i)) {
            a.ties++; // round has tickets, so an undecided leg is a 50/50 tie
            continue;
          }
          const right = bit(r.majority_mask, i) === bit(r.result_mask, i);
          a.calls++;
          if (right) a.right++;
          if (bit(r.consensus_mask, i)) {
            a.consensusCalls++;
            if (right) a.consensusRight++;
          }
        }
      }
      for (const a of touched) {
        a.rounds++;
        a.tickets += r.tickets;
        if (!r.crowd_wrong && r.decided_mask !== 0) a.perfect++;
      }
    }
    const keys = [...agg.keys()];
    stmts.push(
      keys.length
        ? db
            .prepare(
              `DELETE FROM crowd_daily WHERE day = ? AND (asset || '|' || mode) NOT IN (${marks(keys.length)})`,
            )
            .bind(day, ...keys)
        : db.prepare("DELETE FROM crowd_daily WHERE day = ?").bind(day),
    );
    for (const [k, a] of agg) {
      const [asset, mode] = k.split("|") as [string, string];
      stmts.push(
        db
          .prepare(
            `INSERT INTO crowd_daily (day, asset, mode, rounds, calls, majority_right, consensus_calls,
               consensus_right, ties, tickets, perfect, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(day, asset, mode) DO UPDATE SET rounds = excluded.rounds,
               calls = excluded.calls, majority_right = excluded.majority_right,
               consensus_calls = excluded.consensus_calls, consensus_right = excluded.consensus_right,
               ties = excluded.ties, tickets = excluded.tickets, perfect = excluded.perfect,
               updated_at = excluded.updated_at
             WHERE crowd_daily.rounds IS NOT excluded.rounds OR crowd_daily.calls IS NOT excluded.calls
               OR crowd_daily.majority_right IS NOT excluded.majority_right
               OR crowd_daily.consensus_calls IS NOT excluded.consensus_calls
               OR crowd_daily.consensus_right IS NOT excluded.consensus_right
               OR crowd_daily.ties IS NOT excluded.ties OR crowd_daily.tickets IS NOT excluded.tickets
               OR crowd_daily.perfect IS NOT excluded.perfect`,
          )
          .bind(
            day,
            asset,
            mode,
            a.rounds,
            a.calls,
            a.right,
            a.consensusCalls,
            a.consensusRight,
            a.ties,
            a.tickets,
            a.perfect,
            now,
          ),
      );
    }
  }
  await db.batch([...stmts, ...extra]);
}

/** Drop every rollup and the job's cursors; the next runs rebuild from the read model. */
export async function resetCrowdRollup(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM round_crowd"),
    db.prepare("DELETE FROM crowd_buckets"),
    db.prepare("DELETE FROM crowd_daily"),
    db.prepare("DELETE FROM export_cache"),
    db
      .prepare("DELETE FROM indexer_cursor WHERE name IN (?, ?, ?)")
      .bind(CURSOR_EVENTS, CURSOR_BACKFILL, CURSOR_DAYS),
  ]);
}
