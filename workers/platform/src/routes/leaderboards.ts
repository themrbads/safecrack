// Owned by workstream: leaderboards. Boards are read from precomputed rows (the cron job in
// src/leaderboards/job.ts writes them); a request never aggregates tickets. "My rank" below the
// top 200 adds up board_daily rows, cached 60 s per wallet.
//
//   GET  /leaderboards/:scope/:period?metric&limit&cursor   public, ETag + 304, 15 s isolate cache
//   GET  /leaderboards/:scope/:period/me?metric              session
//   POST /leaderboards/flags/:id/appeal {note}               session (the flagged wallet)
//   GET  /admin/leaderboards/flags?status                    session + ADMIN_WALLETS
//   POST /admin/leaderboards/flags/:id {status}              session + ADMIN_WALLETS
//
// Identity on a row comes from the profile card (profiles-stats): a hidden wallet is never sent,
// a private profile sends no name and no wallet, and opted-out players are left out. Whether a
// row is "you" is the /me rank, matched by the page; the shared (cached) board never carries a
// per-viewer flag.
import { LEGS } from "@safecrack/shared";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/session";
import { canReadAccess, communityAccess } from "../communities/policy";
import { viewerOf } from "../communities/viewer";
import { canUseRoom, teamAccess } from "../teams/policy";
import { walletStatement } from "../leaderboards/aggregate";
import { daysOfPairs } from "../leaderboards/flags";
import { enabled } from "../leaderboards/job";
import { dayRange, EARLIEST, parsePeriod } from "../leaderboards/periods";
import { METRICS, MIN_CALLS, type Metric, metricScore, TOP_N } from "../leaderboards/ranking";
import { GLOBAL, markDirty, SCOPE_RE } from "../leaderboards/rebuild";
import { periodAt } from "../leaderboards/periods";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { rateLimit } from "../lib/rate-limit";
import { jsonBody } from "../lib/validate";
import { getProfileCards, PRIVACY_LAG_MS } from "../profiles/cards";

export const leaderboards = new Hono<AppBindings>();

/** A board whose newest change has waited this long is labelled stale. */
export const STALE_SECS = 1800;
const CACHE_MS = 15_000;
/** A board nobody has built yet (unknown scope, a day nobody played) is remembered this long. */
const EMPTY_CACHE_MS = 60_000;
const CACHE_MAX = 200;
/** Rank lookups a wallet may make a minute (the page asks once per board it shows). */
const ME_PER_MINUTE = 30;
const ABOVE_CACHE_MS = 60_000;
const ABOVE_CACHE_MAX = 500;

export const nowSecs = () => Math.floor(Date.now() / 1000);

leaderboards.use("/leaderboards/*", async (c, next) => {
  if (!enabled(c.env)) throw new ApiException("not_found", "Route not found");
  await next();
});
leaderboards.use("/admin/leaderboards/*", async (c, next) => {
  if (!enabled(c.env)) throw new ApiException("not_found", "Route not found");
  await next();
});

interface Meta {
  computed_at: number | null;
  row_count: number;
  players: number;
  eligible: number;
  tickets: number;
  calls: number;
  correct: number;
  cutoffs: string;
  dirty: number;
  dirty_since: number | null;
}

function boardArgs(c: {
  req: { param(k: string): string | undefined; query(k: string): string | undefined };
}) {
  const scope = c.req.param("scope") ?? "";
  if (!SCOPE_RE.test(scope)) throw new ApiException("bad_request", "Unknown scope");
  const now = nowSecs();
  const period = parsePeriod(c.req.param("period") ?? "", now);
  // Nothing exists before the game or after today, so those reads never reach D1.
  if (!period || period.end <= EARLIEST || period.start > now) {
    throw new ApiException("bad_request", "Unknown period");
  }
  const metric = (c.req.query("metric") ?? "accuracy") as Metric;
  if (!METRICS.includes(metric)) throw new ApiException("bad_request", "Unknown metric");
  if (metric === "improved" && period.kind === "all") {
    throw new ApiException("bad_request", "improved needs a day, week or month");
  }
  return { scope, period, metric };
}

/**
 * Boards of a community (scope `community:<id>`) follow the community's own read rule: public
 * and live ones are open, private and archived ones only for their members and team. Anyone else
 * gets the same 404 as for a board nobody built. (Communities workstream.)
 */
async function assertBoardReadable(
  c: Context<AppBindings>,
  scope: string,
  wallet: string | null,
): Promise<void> {
  if (scope.startsWith("team:")) {
    // A team's board is for its active roster only (teams workstream); with the flag off it is gone.
    const ok =
      c.env.FEATURE_TEAMS === "on" &&
      canUseRoom(await teamAccess(c.env, scope.slice("team:".length), wallet, { fresh: true }));
    if (!ok) throw new ApiException("not_found", "Not available");
    c.header("cache-control", "private, no-store");
    return;
  }
  if (!scope.startsWith("community:")) return;
  const access = await communityAccess(c.env, scope.slice("community:".length), wallet, {
    fresh: true,
  });
  if (!canReadAccess(access)) throw new ApiException("not_found", "Not available");
  c.header("cache-control", "private, no-store");
}

const META_SQL = `SELECT computed_at, row_count, players, eligible, tickets, calls, correct,
  cutoffs, dirty, dirty_since FROM board_meta WHERE scope = ? AND period_key = ?`;

const isStale = (m: Meta | null, now: number) =>
  !!m && m.dirty === 1 && m.dirty_since !== null && now - m.dirty_since > STALE_SECS;

function summary(m: Meta | null, now: number) {
  return {
    computedAt: m?.computed_at ?? null,
    stale: isStale(m, now),
    totals: {
      players: m?.players ?? 0,
      eligible: m?.eligible ?? 0,
      tickets: m?.tickets ?? 0,
      calls: m?.calls ?? 0,
      correct: m?.correct ?? 0,
      accuracy: m && m.calls > 0 ? m.correct / m.calls : null,
    },
  };
}

// The last D1 read per URL, per isolate: popular boards cost no D1 reads in between. Only raw
// rows are kept. Names, wallets and privacy come from the profile cards on every request, so a
// privacy change shows as soon as the card cache lets it (PRIVACY_LAG_MS, immediately in the
// isolate that took the change), not after the board cache expires.
interface Cached {
  at: number;
  ttl: number;
  head: Record<string, unknown>;
  rows: EntryRow[];
  startRank: number;
  /** Cursor for the page after this one; carries no wallet. */
  next: Cursor | null;
}
const cache = new Map<string, Cached>();
export const clearBoardCache = () => {
  cache.clear();
  aboveCache.clear();
};

/** The ETag is a hash of the answer itself, so a privacy or flag change that alters it alters it. */
async function etagOf(body: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `W/"lb-${[...digest.slice(0, 10)].map((b) => b.toString(16).padStart(2, "0")).join("")}"`;
}

// Board order: score, tickets (more first), last slot (earlier first), wallet. A rank is the
// number of rows at or before a row in this order (idx_board_entries_order), counted when read.
/** SQL: row `a` sorts strictly after the key (k = score, tickets, slot, wallet expressions). */
const sortsAfter = (a: string, k: readonly [string, string, string, string]) =>
  `(${a}.score < ${k[0]} OR (${a}.score = ${k[0]} AND (${a}.tickets < ${k[1]} OR (${a}.tickets = ${k[1]}
    AND (${a}.last_slot > ${k[2]} OR (${a}.last_slot = ${k[2]} AND ${a}.wallet > ${k[3]}))))))`;
const ORDER = "ORDER BY e.score DESC, e.tickets DESC, e.last_slot ASC, e.wallet ASC";

/**
 * Page cursor: the score and tickets of the last row served and how many rows of that tie group
 * were served. No wallet and no slot, so a cursor says nothing a page didn't already show. The
 * page after a cursor starts at the first row not strictly before (score, tickets), skipping
 * `skip` rows. Rows that arrive or leave in a rebuild shift a tie group by at most their count.
 */
interface Cursor {
  score: number;
  tickets: number;
  skip: number;
}
const b64 = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s: string) => atob(s.replace(/-/g, "+").replace(/_/g, "/"));
export const encodeCursor = (k: Cursor) => b64(JSON.stringify([k.score, k.tickets, k.skip]));
export function decodeCursor(raw: string | undefined): Cursor | null | undefined {
  if (raw === undefined || raw === "") return undefined;
  try {
    const v: unknown = JSON.parse(unb64(raw));
    if (
      Array.isArray(v) &&
      v.length === 3 &&
      typeof v[0] === "number" &&
      Number.isFinite(v[0]) &&
      Number.isInteger(v[1]) &&
      Number.isInteger(v[2]) &&
      v[2] >= 0 &&
      v[2] <= TOP_N
    ) {
      return { score: v[0], tickets: v[1], skip: v[2] };
    }
  } catch {
    // fall through
  }
  return null;
}

describeRoute({
  method: "get",
  path: "/api/v1/leaderboards/{scope}/{period}",
  summary:
    "A board: scope global|community:<id>|tournament:<id>|team:<id>, period daily|weekly|monthly|all or a key (day:YYYY-MM-DD, week:<Monday>, month:YYYY-MM). Rows follow each player's privacy choices.",
  tags: ["leaderboards"],
  query: z.object({
    metric: z.enum(METRICS).optional(),
    limit: z.coerce.number().int().min(1).max(TOP_N).optional(),
    cursor: z.string().optional(),
  }),
});
leaderboards.get("/leaderboards/:scope/:period", async (c) => {
  const { scope, period, metric } = boardArgs(c);
  await assertBoardReadable(
    c,
    scope,
    scope.startsWith("community:") || scope.startsWith("team:") ? await viewerOf(c) : null,
  );
  const limit = Number(c.req.query("limit") ?? 50);
  const after = decodeCursor(c.req.query("cursor"));
  if (!Number.isInteger(limit) || limit < 1 || limit > TOP_N || after === null) {
    throw new ApiException("bad_request", "Bad limit or cursor");
  }
  const key = `${scope}|${period.key}|${metric}|${limit}|${c.req.query("cursor") ?? ""}`;
  const now = nowSecs();
  const ifNoneMatch = c.req.header("if-none-match");
  // Browsers may keep a board no longer than a privacy change takes to spread.
  if (!c.res.headers.has("cache-control")) {
    c.header("cache-control", `public, max-age=${PRIVACY_LAG_MS / 1000}`);
  }
  const communityBoard = scope.startsWith("community:") || scope.startsWith("team:");
  let got = communityBoard ? undefined : cache.get(key);
  if (!got || Date.now() - got.at >= got.ttl) {
    got = await readBoard(c.env.DB, scope, period, metric, limit, after, now);
    if (!communityBoard) {
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
      cache.set(key, got);
    }
  }
  const cards = await getProfileCards(
    c.env,
    got.rows.map((r) => r.wallet),
  );
  const items = got.rows.flatMap((r, i) => {
    const card = cards.get(r.wallet);
    if (!card || card.hideFromBoards) return []; // opted out: the rank is skipped, not reused
    return [publicRow(r, got.startRank + i, card)];
  });
  const body = { ...got.head, items, nextCursor: got.next ? encodeCursor(got.next) : null };
  const etag = await etagOf(body);
  c.header("etag", etag);
  if (ifNoneMatch === etag) return c.body(null, 304);
  return c.json(body);
});

export async function readBoard(
  db: D1Database,
  scope: string,
  period: ReturnType<typeof boardArgs>["period"],
  metric: Metric,
  limit: number,
  after: Cursor | undefined,
  now: number,
): Promise<Cached> {
  const meta = await db.prepare(META_SQL).bind(scope, period.key).first<Meta>();
  const head = {
    scope,
    period: { key: period.key, kind: period.kind, start: period.start, end: period.end },
    metric,
    minCalls: MIN_CALLS,
    ...summary(meta, now),
  };
  const empty = { at: Date.now(), ttl: EMPTY_CACHE_MS, head, rows: [], startRank: 1, next: null };
  if (!meta?.computed_at) return empty;
  const base = [scope, period.key, metric] as const;
  // Rows not strictly before the cursor's (score, tickets), skipping the ones already served.
  const NOT_BEFORE = "(e.score < ?4 OR (e.score = ?4 AND e.tickets <= ?5))";
  const BEFORE = "(e.score > ?4 OR (e.score = ?4 AND e.tickets > ?5))";
  const [rowsRes, aheadRes] = await db.batch([
    db
      .prepare(
        `SELECT e.wallet, e.score, e.calls, e.correct, e.tickets, e.perfect, e.streak, e.last_slot
         FROM board_entries e WHERE e.scope = ?1 AND e.period_key = ?2 AND e.metric = ?3
         ${after ? `AND ${NOT_BEFORE}` : ""}
         ${ORDER} LIMIT ${after ? "?6 OFFSET ?7" : "?4"}`,
      )
      .bind(
        ...base,
        ...(after ? [after.score, after.tickets] : []),
        limit + 1,
        ...(after ? [after.skip] : []),
      ),
    after
      ? db
          .prepare(
            `SELECT COUNT(*) AS n FROM board_entries e
             WHERE e.scope = ?1 AND e.period_key = ?2 AND e.metric = ?3 AND ${BEFORE}`,
          )
          .bind(...base, after.score, after.tickets)
      : db.prepare("SELECT 0 AS n"),
  ]);
  const raw = (rowsRes?.results ?? []) as EntryRow[];
  const rows = raw.slice(0, limit);
  const before = (aheadRes?.results?.[0] as { n: number } | undefined)?.n ?? 0;
  const last = rows[rows.length - 1];
  let next: Cursor | null = null;
  if (raw.length > limit && last) {
    const sameAsLast = (r: { score: number; tickets: number }) =>
      r.score === last.score && r.tickets === last.tickets;
    const served = rows.filter(sameAsLast).length;
    const carried = after && sameAsLast(after) ? after.skip : 0;
    next = { score: last.score, tickets: last.tickets, skip: carried + served };
  }
  return {
    at: Date.now(),
    ttl: CACHE_MS,
    head,
    rows,
    startRank: before + (after?.skip ?? 0) + 1,
    next,
  };
}

interface EntryRow {
  wallet: string;
  score: number;
  calls: number;
  correct: number;
  tickets: number;
  perfect: number;
  streak: number;
  last_slot: number;
}

type Card = Awaited<ReturnType<typeof getProfileCards>> extends Map<string, infer C> ? C : never;

/** What the page may know about a row. A private profile shows nothing but its numbers. */
const publicRow = (r: EntryRow, rank: number, card: Card) => {
  const priv = card.private;
  return {
    rank,
    wallet: priv ? null : card.wallet,
    handle: priv ? null : card.handle,
    displayName: priv ? null : card.displayName,
    avatar: priv ? null : card.avatar,
    href: card.href,
    score: r.score,
    calls: r.calls,
    correct: r.correct,
    accuracy: r.calls > 0 ? r.correct / r.calls : null,
    tickets: r.tickets,
    perfect: r.perfect,
    streak: r.streak,
  };
};

describeRoute({
  method: "get",
  path: "/api/v1/leaderboards/{scope}/{period}/me",
  summary:
    "Your rank on a board. Exact in the top 200; below that, counted from the daily totals for accuracy, correct, perfect and tickets on the global board, else approx: true. Also lists your flagged tails.",
  tags: ["leaderboards"],
  auth: true,
  query: z.object({ metric: z.enum(METRICS).optional() }),
});
leaderboards.get("/leaderboards/:scope/:period/me", requireSession, async (c) => {
  const { scope, period, metric } = boardArgs(c);
  const wallet = c.get("wallet") as string;
  await assertBoardReadable(c, scope, wallet);
  await rateLimit(c.env, `lb-me:${wallet}`, ME_PER_MINUTE, 60, "Too many rank lookups");
  const db = c.env.DB;
  const now = nowSecs();
  const [entryRes, metaRes, mineRes, flagRes] = await db.batch([
    db
      .prepare(
        `SELECT e.score, e.calls, e.correct, e.tickets, e.perfect, e.streak,
                (SELECT COUNT(*) FROM board_entries o
                 WHERE o.scope = e.scope AND o.period_key = e.period_key AND o.metric = e.metric
                   AND NOT ${sortsAfter("o", ["e.score", "e.tickets", "e.last_slot", "e.wallet"])}) AS rank
         FROM board_entries e WHERE e.scope = ? AND e.period_key = ? AND e.metric = ? AND e.wallet = ?`,
      )
      .bind(scope, period.key, metric, wallet),
    db.prepare(META_SQL).bind(scope, period.key),
    walletStatement(db, period, wallet),
    db
      .prepare(
        `SELECT id, reason, status, appealed_at FROM board_flags
         WHERE wallet = ? AND status <> 'cleared' ORDER BY id LIMIT 20`,
      )
      .bind(wallet),
  ]);
  const meta = (metaRes?.results?.[0] as Meta | undefined) ?? null;
  const entry = entryRes?.results?.[0] as
    | {
        rank: number;
        score: number;
        calls: number;
        correct: number;
        tickets: number;
        perfect: number;
        streak: number;
      }
    | undefined;
  const mine = (mineRes?.results?.[0] ?? { tickets: 0, correct: 0, perfect: 0, last_slot: 0 }) as {
    tickets: number;
    correct: number;
    perfect: number;
    last_slot: number;
  };
  const calls = mine.tickets * LEGS;
  const base = {
    wallet,
    scope,
    periodKey: period.key,
    metric,
    minCalls: MIN_CALLS,
    ...summary(meta, now),
    calls,
    correct: mine.correct,
    tickets: mine.tickets,
    perfect: mine.perfect,
    callsNeeded: Math.max(0, MIN_CALLS - calls),
    // Tails that don't count toward rank (still on chain and in your stats). You may appeal.
    excludedTails: flagRes?.results ?? [],
  };
  if (entry)
    return c.json({ ...base, rank: entry.rank, score: entry.score, inTop: true, approx: false });
  if (calls < MIN_CALLS)
    return c.json({ ...base, rank: null, score: null, inTop: false, approx: false });

  // Below the stored top 200 (or not on it yet): count who beats this wallet in board_daily,
  // the same rows the board is built from (opted-out wallets and flagged tails left out).
  const score = metricScore(metric, {
    wallet,
    tickets: mine.tickets,
    calls,
    correct: mine.correct,
    perfect: mine.perfect,
    streak: 0,
    lastSlot: 0,
    prevCalls: 0,
    prevCorrect: 0,
    isNew: false,
    tailed: 0,
  });
  const countable =
    scope === GLOBAL && ["accuracy", "correct", "perfect", "volume"].includes(metric);
  if (countable && score !== null) {
    const rank = await countAbove(db, period, metric, score, wallet, {
      tickets: mine.tickets,
      slot: mine.last_slot,
    });
    return c.json({ ...base, rank, score, inTop: rank <= TOP_N, approx: false });
  }
  return c.json({
    ...base,
    rank: null,
    score,
    inTop: false,
    approx: true,
    beyond: meta?.row_count ? TOP_N : 0,
    outOf: meta?.eligible ?? 0,
  });
});

const aboveCache = new Map<string, { at: number; rank: number }>();

/**
 * 1 + wallets ahead of this one in board order, counted from board_daily: a better score, or the
 * same score (within the 1e-12 the board rounds to) and more tickets, an earlier last ticket, or
 * a smaller wallet. Cached 60 s per wallet.
 */
async function countAbove(
  db: D1Database,
  period: Parameters<typeof dayRange>[0],
  metric: Metric,
  score: number,
  wallet: string,
  tie: { tickets: number; slot: number },
): Promise<number> {
  const key = `${period.key}|${metric}|${wallet}|${score}|${tie.tickets}|${tie.slot}`;
  const hit = aboveCache.get(key);
  if (hit && Date.now() - hit.at < ABOVE_CACHE_MS) return hit.rank;
  const z = 1.96;
  const expr =
    metric === "accuracy"
      ? // Wilson lower bound in SQL (D1 has the math functions), same formula as shared/stats.
        `((CAST(k AS REAL) / c + ${z * z} / (2.0 * c)
           - ${z} * sqrt((CAST(k AS REAL) / c) * (1 - CAST(k AS REAL) / c) / c + ${z * z} / (4.0 * c * c)))
          / (1 + ${z * z} / c))`
      : metric === "correct"
        ? "k"
        : metric === "perfect"
          ? "p"
          : "n";
  const { from, to } = dayRange(period);
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS above FROM (
         SELECT wallet, SUM(tickets) * ${LEGS} AS c, SUM(correct) AS k, SUM(perfect) AS p,
                SUM(tickets) AS n, MAX(last_slot) AS sl
         FROM board_daily WHERE day >= ? AND day < ? AND wallet <> ?
           AND wallet NOT IN (SELECT wallet FROM profiles WHERE hide_from_boards = 1)
         GROUP BY wallet HAVING c >= ?)
       WHERE ${expr} > ?5 + 1e-12
          OR (${expr} >= ?5 - 1e-12 AND (n > ?6 OR (n = ?6 AND (sl < ?7 OR (sl = ?7 AND wallet < ?8)))))`,
    )
    .bind(from, to, wallet, MIN_CALLS, score, tie.tickets, tie.slot, wallet)
    .first<{ above: number }>();
  const rank = (row?.above ?? 0) + 1;
  if (aboveCache.size >= ABOVE_CACHE_MAX)
    aboveCache.delete(aboveCache.keys().next().value as string);
  aboveCache.set(key, { at: Date.now(), rank });
  return rank;
}

describeRoute({
  method: "post",
  path: "/api/v1/leaderboards/flags/{id}/appeal",
  summary:
    "Ask for a review of a flag on your own tails (the page shows which ones don't count). Admins see the note.",
  tags: ["leaderboards"],
  auth: true,
  body: z.object({ note: z.string().min(1).max(280) }),
});
const appealBody = z.object({ note: z.string().trim().min(1).max(280) });
leaderboards.post(
  "/leaderboards/flags/:id/appeal",
  requireSession,
  jsonBody(appealBody),
  async (c) => {
    const wallet = c.get("wallet") as string;
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id < 1) throw new ApiException("bad_request", "Bad id");
    await rateLimit(c.env, `lb-appeal:${wallet}`, 5, 86_400, "Too many appeals today");
    const res = await c.env.DB.prepare(
      `UPDATE board_flags SET appeal_note = ?, appealed_at = ?
       WHERE id = ? AND wallet = ? AND status <> 'cleared'`,
    )
      .bind(c.req.valid("json").note, nowSecs(), id, wallet)
      .run();
    if (!res.meta.changes) throw new ApiException("not_found", "No such flag");
    return c.json({ ok: true, id });
  },
);

// ---------------------------------------------------------------------------------------------
// Review list (no automatic bans: an admin confirms or clears each flag)

function requireAdmin(env: AppBindings["Bindings"], wallet: string | undefined) {
  const admins = (env.ADMIN_WALLETS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!wallet || !admins.includes(wallet)) throw new ApiException("forbidden", "Admins only");
}

describeRoute({
  method: "get",
  path: "/api/v1/admin/leaderboards/flags",
  summary: "Wash-tail and sybil review list (ADMIN_WALLETS only).",
  tags: ["leaderboards", "admin"],
  auth: true,
  query: z.object({ status: z.enum(["open", "confirmed", "cleared"]).optional() }),
});
leaderboards.get("/admin/leaderboards/flags", requireSession, async (c) => {
  requireAdmin(c.env, c.get("wallet"));
  const status = c.req.query("status") ?? "open";
  if (!["open", "confirmed", "cleared"].includes(status)) {
    throw new ApiException("bad_request", "Unknown status");
  }
  const { results } = await c.env.DB.prepare(
    `SELECT id, wallet, related, reason, evidence, status, created_at, reviewed_at, reviewed_by,
            appeal_note, appealed_at FROM board_flags WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT 200`,
  )
    .bind(status)
    .all<{ evidence: string } & Record<string, unknown>>();
  return c.json({
    items: results.map((r) => ({ ...r, evidence: JSON.parse(r.evidence) as unknown })),
  });
});

const reviewBody = z.object({ status: z.enum(["confirmed", "cleared", "open"]) });

describeRoute({
  method: "post",
  path: "/api/v1/admin/leaderboards/flags/{id}",
  summary: "Confirm or clear a flag. Cleared: the tails count again from the next rebuild.",
  tags: ["leaderboards", "admin"],
  auth: true,
  body: reviewBody,
});
leaderboards.post(
  "/admin/leaderboards/flags/:id",
  requireSession,
  jsonBody(reviewBody),
  async (c) => {
    const wallet = c.get("wallet");
    requireAdmin(c.env, wallet);
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id < 1) throw new ApiException("bad_request", "Bad id");
    const { status } = c.req.valid("json");
    const now = nowSecs();
    const res = await c.env.DB.prepare(
      "UPDATE board_flags SET status = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?",
    )
      .bind(status, now, wallet, id)
      .run();
    if (!res.meta.changes) throw new ApiException("not_found", "No such flag");
    // Every day the pair has tickets in changes (closed ones too), and so do the week, month
    // and all-time boards holding it: mark the days dirty, the job cascades the rest.
    const flag = await c.env.DB.prepare("SELECT wallet, related FROM board_flags WHERE id = ?")
      .bind(id)
      .first<{ wallet: string; related: string }>();
    if (flag) {
      const days = await daysOfPairs(c.env.DB, [{ owner: flag.wallet, poster: flag.related }]);
      const keys = days.map((d) => periodAt("day", d).key);
      if (keys.length > 0) await c.env.DB.batch(markDirty(c.env.DB, GLOBAL, keys, now));
    }
    return c.json({ ok: true, id, status });
  },
);
