// Owned by workstream: leaderboards. Boards are read from precomputed rows (the cron job in
// src/leaderboards/job.ts writes them); a request never aggregates tickets, except "my rank"
// below the top 200, which reads one wallet's own tickets.
//
//   GET  /leaderboards/:scope/:period?metric&limit&cursor   public, ETag + 304, 15 s isolate cache
//   GET  /leaderboards/:scope/:period/me?metric              session
//   GET  /admin/leaderboards/flags?status                    session + ADMIN_WALLETS
//   POST /admin/leaderboards/flags/:id {status}              session + ADMIN_WALLETS
import { LEGS } from "@safecrack/shared";
import { Hono } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/session";
import { walletStatement } from "../leaderboards/aggregate";
import { enabled } from "../leaderboards/job";
import { parsePeriod } from "../leaderboards/periods";
import { METRICS, MIN_CALLS, type Metric, metricScore, TOP_N } from "../leaderboards/ranking";
import { GLOBAL, keysAt, markDirty, SCOPE_RE, tableExists } from "../leaderboards/rebuild";
import type { AppBindings } from "../lib/env";
import { ApiException } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { jsonBody } from "../lib/validate";

export const leaderboards = new Hono<AppBindings>();

/** A board whose newest change has waited this long is labelled stale. */
export const STALE_SECS = 600;
const CACHE_MS = 15_000;
const CACHE_MAX = 200;

const nowSecs = () => Math.floor(Date.now() / 1000);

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
  const period = parsePeriod(c.req.param("period") ?? "", nowSecs());
  if (!period) throw new ApiException("bad_request", "Unknown period");
  const metric = (c.req.query("metric") ?? "accuracy") as Metric;
  if (!METRICS.includes(metric)) throw new ApiException("bad_request", "Unknown metric");
  if (metric === "improved" && period.kind === "all") {
    throw new ApiException("bad_request", "improved needs a day, week or month");
  }
  return { scope, period, metric };
}

async function readMeta(db: D1Database, scope: string, periodKey: string): Promise<Meta | null> {
  return db
    .prepare(
      `SELECT computed_at, row_count, players, eligible, tickets, calls, correct, cutoffs, dirty,
              dirty_since FROM board_meta WHERE scope = ? AND period_key = ?`,
    )
    .bind(scope, periodKey)
    .first<Meta>();
}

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

// The last answer per URL, per isolate, for 15 s: popular boards cost no D1 reads in between.
const cache = new Map<string, { at: number; etag: string; body: unknown }>();
export const clearBoardCache = () => cache.clear();

const etagOf = (m: Meta | null, key: string) =>
  `W/"lb-${m?.computed_at ?? 0}-${m?.dirty ?? 0}-${m?.row_count ?? 0}-${key.length}-${hash(key)}"`;

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

const cursorOf = (raw: string | undefined): number | null => {
  if (raw === undefined) return 0;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= TOP_N ? n : null;
};

describeRoute({
  method: "get",
  path: "/api/v1/leaderboards/{scope}/{period}",
  summary:
    "A board: scope global|community:<id>|tournament:<id>|team:<id>, period daily|weekly|monthly|all or a key (day:YYYY-MM-DD, week:<Monday>, month:YYYY-MM). Rows link to /u/:handle.",
  tags: ["leaderboards"],
  query: z.object({
    metric: z.enum(METRICS).optional(),
    limit: z.coerce.number().int().min(1).max(TOP_N).optional(),
    cursor: z.string().optional(),
  }),
});
leaderboards.get("/leaderboards/:scope/:period", async (c) => {
  const { scope, period, metric } = boardArgs(c);
  const limit = Number(c.req.query("limit") ?? 50);
  const after = cursorOf(c.req.query("cursor"));
  if (!Number.isInteger(limit) || limit < 1 || limit > TOP_N || after === null) {
    throw new ApiException("bad_request", "Bad limit or cursor");
  }
  const key = `${scope}|${period.key}|${metric}|${limit}|${after}`;
  const now = nowSecs();
  const ifNoneMatch = c.req.header("if-none-match");
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    c.header("etag", hit.etag);
    c.header("cache-control", "public, max-age=15");
    if (ifNoneMatch === hit.etag) return c.body(null, 304);
    return c.json(hit.body);
  }
  const db = c.env.DB;
  const meta = await readMeta(db, scope, period.key);
  const etag = etagOf(meta, key);
  c.header("etag", etag);
  c.header("cache-control", "public, max-age=15");
  if (ifNoneMatch === etag) return c.body(null, 304);

  const profiles = await tableExists(db, "profiles", now);
  const { results } = await db
    .prepare(
      profiles
        ? `SELECT e.wallet, e.rank, e.score, e.calls, e.correct, e.tickets, e.perfect, e.streak,
                  CASE WHEN p.profile_visibility = 'public' THEN p.handle END AS handle,
                  CASE WHEN p.profile_visibility = 'public' THEN p.display_name END AS display_name,
                  CASE WHEN p.profile_visibility = 'public' THEN p.avatar END AS avatar
           FROM board_entries e LEFT JOIN profiles p ON p.wallet = e.wallet
           WHERE e.scope = ? AND e.period_key = ? AND e.metric = ? AND e.rank > ?
             AND COALESCE(p.hide_from_boards, 0) = 0
           ORDER BY e.rank LIMIT ?`
        : `SELECT wallet, rank, score, calls, correct, tickets, perfect, streak,
                  NULL AS handle, NULL AS display_name, NULL AS avatar
           FROM board_entries WHERE scope = ? AND period_key = ? AND metric = ? AND rank > ?
           ORDER BY rank LIMIT ?`,
    )
    .bind(scope, period.key, metric, after, limit + 1)
    .all<Row>();
  const items = results.slice(0, limit).map(publicRow);
  const last = items[items.length - 1];
  const body = {
    scope,
    period: { key: period.key, kind: period.kind, start: period.start, end: period.end },
    metric,
    minCalls: MIN_CALLS,
    ...summary(meta, now),
    items,
    nextCursor: results.length > limit && last ? String(last.rank) : null,
  };
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at: Date.now(), etag, body });
  return c.json(body);
});

interface Row {
  wallet: string;
  rank: number;
  score: number;
  calls: number;
  correct: number;
  tickets: number;
  perfect: number;
  streak: number;
  handle: string | null;
  display_name: string | null;
  avatar: string | null;
}

const publicRow = (r: Row) => ({
  rank: r.rank,
  wallet: r.wallet,
  handle: r.handle,
  displayName: r.display_name,
  avatar: r.avatar,
  score: r.score,
  calls: r.calls,
  correct: r.correct,
  accuracy: r.calls > 0 ? r.correct / r.calls : null,
  tickets: r.tickets,
  perfect: r.perfect,
  streak: r.streak,
});

describeRoute({
  method: "get",
  path: "/api/v1/leaderboards/{scope}/{period}/me",
  summary:
    "Your rank on a board. Exact in the top 200; below that, counted from player_stats_daily when it exists, else approx: true.",
  tags: ["leaderboards"],
  auth: true,
  query: z.object({ metric: z.enum(METRICS).optional() }),
});
leaderboards.get("/leaderboards/:scope/:period/me", requireSession, async (c) => {
  const { scope, period, metric } = boardArgs(c);
  const wallet = c.get("wallet") as string;
  const db = c.env.DB;
  const now = nowSecs();
  const [entryRes, metaRes, mineRes] = await db.batch([
    db
      .prepare(
        `SELECT rank, score, calls, correct, tickets, perfect, streak FROM board_entries
         WHERE scope = ? AND period_key = ? AND metric = ? AND wallet = ?`,
      )
      .bind(scope, period.key, metric, wallet),
    db
      .prepare(
        `SELECT computed_at, row_count, players, eligible, tickets, calls, correct, cutoffs, dirty,
                dirty_since FROM board_meta WHERE scope = ? AND period_key = ?`,
      )
      .bind(scope, period.key),
    walletStatement(db, period, wallet),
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
  const mine = (mineRes?.results?.[0] ?? { tickets: 0, correct: 0, perfect: 0 }) as {
    tickets: number;
    correct: number;
    perfect: number;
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
  };
  if (entry)
    return c.json({ ...base, rank: entry.rank, score: entry.score, inTop: true, approx: false });
  if (calls < MIN_CALLS)
    return c.json({ ...base, rank: null, score: null, inTop: false, approx: false });

  // Below the stored top 200 (or not on it yet). Count who beats this wallet in the profiles
  // rollup's daily table for the metrics it holds; otherwise say "beyond 200" and flag approx.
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
  const countable = scope === "global" && ["accuracy", "correct", "volume"].includes(metric);
  if (countable && score !== null && (await tableExists(db, "player_stats_daily", now))) {
    const rank = await countAbove(db, period, metric, score, wallet);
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

/** 1 + wallets whose period numbers (from player_stats_daily) beat `score` on `metric`. */
async function countAbove(
  db: D1Database,
  period: { start: number; end: number; kind: string },
  metric: Metric,
  score: number,
  wallet: string,
): Promise<number> {
  const z = 1.96;
  const expr =
    metric === "accuracy"
      ? // Wilson lower bound in SQL (D1 has the math functions), same formula as shared/stats.
        `((CAST(k AS REAL) / c + ${z * z} / (2.0 * c)
           - ${z} * sqrt((CAST(k AS REAL) / c) * (1 - CAST(k AS REAL) / c) / c + ${z * z} / (4.0 * c * c)))
          / (1 + ${z * z} / c))`
      : metric === "correct"
        ? "k"
        : "n";
  const dayOf = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS above FROM (
         SELECT wallet, SUM(calls) AS c, SUM(correct) AS k, SUM(tickets) AS n
         FROM player_stats_daily WHERE day >= ? AND day < ? AND wallet <> ?
         GROUP BY wallet HAVING c >= ?)
       WHERE ${expr} > ?`,
    )
    .bind(
      period.kind === "all" ? "0000" : dayOf(period.start),
      period.kind === "all" ? "9999" : dayOf(period.end),
      wallet,
      MIN_CALLS,
      score + 1e-12,
    )
    .first<{ above: number }>();
  return (row?.above ?? 0) + 1;
}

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
    `SELECT id, wallet, related, reason, evidence, status, created_at, reviewed_at, reviewed_by
     FROM board_flags WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT 200`,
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
    // The open global boards pick the change up on the next tick.
    await c.env.DB.batch(markDirty(c.env.DB, GLOBAL, keysAt(now), now));
    return c.json({ ok: true, id, status });
  },
);
