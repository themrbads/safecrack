// Owned by workstream: insights. Crowd record, compare, vault history and dataset exports
// (roadmap 6.1, 6.3, 6.4). Behind FEATURE_INSIGHTS: every route here answers 404 until it is "on".
// All reads are of precomputed rows (src/insights/rollup.ts); none scans `tickets` per request.
import { CALL_ASSETS, MARKET_CONDITIONS, MODE_IDS } from "@safecrack/shared";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { z } from "zod";
import { hashToken, requireSession, SESSION_COOKIE } from "../auth/session";
import { parsePattern } from "../insights/crowd";
import {
  DATASETS,
  type Dataset,
  EXPORT_MAX_ROWS,
  FINAL_AFTER_SECS,
  type Format,
  MY_TICKETS_PAGE,
  myTickets,
  parseExportCursor,
  schemaDocument,
  streamExport,
  TICKET_COLUMNS,
  ticketsCsv,
  ticketsJson,
} from "../insights/exports";
import { insightsOn } from "../insights/flag";
import { decodeKey, findRound, roundDetail, STATES, searchRounds } from "../insights/history";
import { hiddenWallets } from "../insights/privacy";
import {
  crowdRecord,
  playerVsCrowd,
  sharedRounds,
  type TicketVsCrowd,
  ticketsVsCrowd,
} from "../insights/summary";
import type { AppBindings } from "../lib/env";
import { ApiException, errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit, rateLimit, spendBudget } from "../lib/rate-limit";
import { queryParams, zAddress } from "../lib/validate";

export const insights = new Hono<AppBindings>();

/** Most wallets one compare call takes (each reads at most ~400 D1 rows: 200 tickets, 200 vaults). */
export const COMPARE_MAX_WALLETS = 5;
/** Lookups of wallets by address: per IP per minute (Durable Object, exact), and multi-wallet
 *  compares per day for everyone (6 wallets × ~400 rows × 200 ≈ 480k reads, under 10% of 5M). */
export const COMPARE_PER_IP_PER_MINUTE = 10;
export const COMPARE_WALLETS_PER_DAY = 200;
/** Personal ticket export pages per day for everyone (each reads at most ~1,000 rows: 500k a day). */
export const MY_EXPORTS_PER_DAY = 500;
/** Bump when the rollup's output changes, so cached and browser-held exports are refetched. */
const ROLLUP_VERSION = "r2";
/** /rounds without from or to looks back this far. */
const HISTORY_DEFAULT_SECS = 30 * 86_400;
/** The widest window one /rounds search reads (about 8,600 vaults per pool). */
export const HISTORY_MAX_SECS = 90 * 86_400;
/** One wallet's personal export pages per day, so one wallet can't spend everyone's budget. */
export const MY_EXPORTS_PER_WALLET_PER_DAY = 20;
/** Per IP: exports per minute; and uncached exports per day for everyone. A full 5,000-row
 *  prices file reads about 25k D1 rows, so 100 of them stay near half the 5M daily reads (ADR 0008). */
export const EXPORTS_PER_IP_PER_MINUTE = 6;
export const EXPORTS_PER_DAY = 100;
/** Per IP per minute for the cheap reads (per isolate; see lib/rate-limit.ts localLimit). */
const READS_PER_IP_PER_MINUTE = 120;

const ip = (c: Context<AppBindings>) => c.req.header("cf-connecting-ip") ?? "local";
const nowSecs = () => Math.floor(Date.now() / 1000);

const gate: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!insightsOn(c.env)) return errorResponse(c, "not_found", "Route not found");
  localLimit(`insights:${ip(c)}`, READS_PER_IP_PER_MINUTE, 60);
  await next();
};
const publicCors = cors({
  origin: "*",
  allowMethods: ["GET"],
  exposeHeaders: ["etag", "x-indexer-cursor", "x-next-cursor"],
});
for (const path of ["/insights/*", "/rounds", "/rounds/*", "/exports/*"]) insights.use(path, gate);
for (const path of ["/insights/crowd", "/rounds", "/rounds/*", "/exports/schema"]) {
  insights.use(path, publicCors);
}

/** YYYY-MM-DD (UTC midnight) or unix seconds. */
const zTime = z
  .string()
  .regex(/^(\d{4}-\d{2}-\d{2}|\d{1,12})$/, "YYYY-MM-DD or unix seconds")
  .transform((s) => (s.includes("-") ? Math.floor(Date.parse(`${s}T00:00:00Z`) / 1000) : Number(s)))
  .refine((n) => Number.isFinite(n) && n >= 0, "not a date");

// ---------------------------------------------------------------------------------------------
// Crowd record

const CrowdQuery = z.object({
  days: z.coerce.number().int().min(1).max(90).default(30),
  mode: z.enum(MODE_IDS).optional(),
});
describeRoute({
  method: "get",
  path: "/api/v1/insights/crowd",
  summary: "How often the crowd's majority call was right: overall, by asset, by vault type, daily",
  tags: ["insights"],
  query: CrowdQuery,
});
insights.get("/insights/crowd", queryParams(CrowdQuery), async (c) => {
  const { days, mode } = c.req.valid("query");
  c.header("cache-control", "public, max-age=60");
  return c.json(await crowdRecord(c.env.DB, days, nowSecs(), mode));
});

// ---------------------------------------------------------------------------------------------
// Compare

const CompareQuery = z.object({
  wallet: z.union([z.literal("me"), zAddress]).default("me"),
  against: z.enum(["crowd", "wallets", "scope"]).default("crowd"),
  wallets: z.string().max(2000).optional(),
  scope: z
    .string()
    .regex(/^(followed|community:[\w-]{1,64}|tournament:[\w-]{1,64})$/)
    .optional(),
  days: z.coerce.number().int().min(1).max(90).default(30),
});
describeRoute({
  method: "get",
  path: "/api/v1/insights/compare",
  summary:
    "A wallet's calls beside the crowd's (or other wallets') over the same vaults. wallet=me needs a session",
  tags: ["insights"],
  query: CompareQuery,
});
insights.get(
  "/insights/compare",
  async (c, next) => ((c.req.query("wallet") ?? "me") === "me" ? requireSession(c, next) : next()),
  queryParams(CompareQuery),
  async (c) => {
    const q = c.req.valid("query");
    const self = c.get("wallet") as string | undefined;
    const subject = q.wallet === "me" ? (self as string) : q.wallet;
    // The subject is never compared with itself: drop it from the list (and repeats).
    const others =
      q.against === "wallets"
        ? [...new Set((q.wallets ?? "").split(",").filter(Boolean))].filter((w) => w !== subject)
        : [];
    if (q.against === "wallets") {
      if (others.length === 0)
        throw new ApiException("bad_request", "Add other wallets: wallets=a,b,c");
      if (others.length > COMPARE_MAX_WALLETS) {
        throw new ApiException("bad_request", `At most ${COMPARE_MAX_WALLETS} wallets per compare`);
      }
      const bad = others.filter((w) => !zAddress.safeParse(w).success);
      if (bad.length)
        throw new ApiException("bad_request", "Not a Solana address", { wallets: bad });
    }
    if (q.against === "scope") {
      // Followed players (social-graph), communities and tournaments come in later waves.
      return c.json({
        wallet: subject,
        against: "scope",
        scope: q.scope ?? null,
        comingSoon: true,
      });
    }
    // Looking wallets up by address is rate limited; comparing several also spends a daily budget.
    if (q.wallet !== "me" || others.length) {
      await rateLimit(c.env, `compare:ip:${ip(c)}`, COMPARE_PER_IP_PER_MINUTE, 60);
    }
    if (others.length) await spendBudget(c.env, "compare-wallets", COMPARE_WALLETS_PER_DAY);
    // Anyone may compare their own wallet. If any other wallet asked for is hidden or private,
    // the whole call answers 404: no partial result and no count of what was left out.
    const hidden = await hiddenWallets(
      c.env.DB,
      [subject, ...others].filter((w) => w !== self),
    );
    if (hidden.size) throw new ApiException("not_found", "Wallet not found");
    const from = nowSecs() - q.days * 86_400;
    const rows = await ticketsVsCrowd(c.env.DB, [subject, ...others], from);
    const by = new Map<string, TicketVsCrowd[]>();
    for (const r of rows) by.set(r.owner, [...(by.get(r.owner) ?? []), r]);
    const mine = by.get(subject) ?? [];
    c.header("cache-control", q.wallet === "me" ? "private, no-store" : "public, max-age=60");
    return c.json({
      wallet: subject,
      days: q.days,
      against: q.against,
      ...playerVsCrowd(mine),
      wallets: others.map((w) => {
        const theirs = by.get(w) ?? [];
        return { wallet: w, ...playerVsCrowd(theirs), shared: sharedRounds(mine, theirs) };
      }),
    });
  },
);

// ---------------------------------------------------------------------------------------------
// History

const RoundsQuery = z.object({
  from: zTime.optional(),
  to: zTime.optional(),
  asset: z.enum(CALL_ASSETS).optional(),
  mode: z.enum(MODE_IDS).optional(),
  state: z.enum(STATES).optional(),
  result: z
    .string()
    .regex(/^[YNyn?]{5}$/, "five of Y, N or ?")
    .optional(),
  crowd: z.enum(["wrong", "right"]).optional(),
  market: z.enum(MARKET_CONDITIONS).optional(),
  q: z.string().trim().min(1).max(48).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(200).optional(),
});
describeRoute({
  method: "get",
  path: "/api/v1/rounds",
  summary: "Search past vaults by date, asset, vault type, outcome pattern, crowd and price action",
  tags: ["insights"],
  query: RoundsQuery,
});
insights.get("/rounds", queryParams(RoundsQuery), async (c) => {
  const q = c.req.valid("query");
  const cursor = decodeKey(q.cursor);
  if (cursor === null) throw new ApiException("bad_request", "Bad cursor");
  // Every search is a window of at most 90 days: no date means the last 30, a lone `to` means
  // the 30 days before it, and a lone `from` runs to now. Filters (mode, crowd, ...) only ever
  // scan inside that window, through the lock_ts indexes.
  const to = q.to;
  const from = q.from ?? (to === undefined ? nowSecs() : to) - HISTORY_DEFAULT_SECS;
  if ((to ?? nowSecs()) - from > HISTORY_MAX_SECS) {
    throw new ApiException("bad_request", "Search at most 90 days at a time: narrow from and to");
  }
  const page = await searchRounds(
    c.env.DB,
    {
      from,
      to,
      asset: q.asset,
      mode: q.mode,
      state: q.state === undefined ? undefined : STATES.indexOf(q.state),
      result: q.result ? (parsePattern(q.result) ?? undefined) : undefined,
      crowd: q.crowd,
      market: q.market,
      q: q.q,
    },
    q.limit,
    cursor,
  );
  c.header("cache-control", "public, max-age=30");
  return c.json(page);
});

const RoundQuery = z.object({ pool: zAddress.optional() });
describeRoute({
  method: "get",
  path: "/api/v1/rounds/{id}",
  summary:
    "One vault: questions, price path, crowd split and its curve before lock, outcome; with a session, also your tickets",
  tags: ["insights"],
  query: RoundQuery,
});
insights.get("/rounds/:id", queryParams(RoundQuery), async (c) => {
  const id = c.req.param("id");
  const { pool } = c.req.valid("query");
  if (!/^\d{1,19}$/.test(id) && !zAddress.safeParse(id).success) {
    throw new ApiException("bad_request", "Use a round address or a numeric round id");
  }
  const r = await findRound(c.env.DB, id, pool);
  if (r === "conflict")
    throw new ApiException("conflict", "Several pools have this round id; add ?pool=");
  if (!r) throw new ApiException("not_found", "Vault not found");
  // Your own tickets only, and only with a session: no wallet can be looked up by address here.
  const viewer = await sessionWallet(c);
  const detail = await roundDetail(c.env.DB, r, viewer ?? undefined);
  await hidePosters(c.env.DB, detail.mine, viewer);
  c.header(
    "cache-control",
    viewer ? "private, no-store" : r.state === 0 ? "public, max-age=5" : "public, max-age=60",
  );
  c.header("vary", "cookie");
  return c.json(detail);
});

// ---------------------------------------------------------------------------------------------
// Exports

describeRoute({
  method: "get",
  path: "/api/v1/exports/schema",
  summary: "Data dictionary, limits and licence (CC0) of the dataset exports",
  tags: ["insights"],
});
insights.get("/exports/schema", (c) => {
  c.header("cache-control", "public, max-age=3600");
  return c.json(schemaDocument());
});

const MyExportQuery = z.object({
  from: zTime.optional(),
  to: zTime.optional(),
  cursor: z.string().max(80).optional(),
});
describeRoute({
  method: "get",
  path: "/api/v1/exports/me/tickets.csv",
  summary: `Your tickets as CSV (also .json); newest first, ${MY_TICKETS_PAGE} a request, then cursor`,
  tags: ["insights"],
  query: MyExportQuery,
  auth: true,
});
insights.get(
  "/exports/me/:file{tickets\\.(csv|json)}",
  requireSession,
  queryParams(MyExportQuery),
  async (c) => {
    const wallet = c.get("wallet") as string;
    const { from, to, cursor: raw } = c.req.valid("query");
    const cursor = parseExportCursor(raw);
    if (cursor === null) throw new ApiException("bad_request", "cursor is <entry_slot>:<ticket>");
    await rateLimit(c.env, `export:me:${wallet}`, EXPORTS_PER_IP_PER_MINUTE, 60);
    await rateLimit(c.env, `export:me:day:${wallet}`, MY_EXPORTS_PER_WALLET_PER_DAY, 86_400);
    await spendBudget(c.env, "exports-me", MY_EXPORTS_PER_DAY);
    const { rows, next } = await myTickets(c.env.DB, wallet, from, to, cursor);
    // The poster column names the wallet you tailed: blank it when that wallet is hidden.
    const posters = rows
      .map((r) => r[POSTER_COL])
      .filter((p): p is string => typeof p === "string");
    const hidden = await hiddenWallets(
      c.env.DB,
      posters.filter((p) => p !== wallet),
    );
    for (const r of rows) if (hidden.has(r[POSTER_COL] as string)) r[POSTER_COL] = null;
    const csv = c.req.param("file").endsWith(".csv");
    c.header("cache-control", "private, no-store");
    if (next) c.header("x-next-cursor", next);
    c.header(
      "content-disposition",
      `attachment; filename="safecrack-my-tickets.${csv ? "csv" : "json"}"`,
    );
    if (csv) {
      c.header("content-type", "text/csv; charset=utf-8");
      return c.body(ticketsCsv(rows));
    }
    c.header("content-type", "application/json; charset=utf-8");
    return c.body(ticketsJson(rows, next, { wallet, builtAt: nowSecs() }));
  },
);

const ExportQuery = z.object({
  from: zTime,
  to: zTime,
  limit: z.coerce.number().int().min(1).default(EXPORT_MAX_ROWS),
  cursor: z.string().max(80).optional(),
});
describeRoute({
  method: "get",
  path: "/api/v1/exports/{dataset}.{format}",
  summary:
    "rounds, crowd or prices as CSV or JSON for a date range: at most 5,000 rows a request, then cursor",
  tags: ["insights"],
  query: ExportQuery,
});
insights.use("/exports/:file{(rounds|crowd|prices)\\.(csv|json)}", publicCors);
insights.get(
  "/exports/:file{(rounds|crowd|prices)\\.(csv|json)}",
  queryParams(ExportQuery),
  async (c) => {
    const [name, ext] = c.req.param("file").split(".") as [Dataset, Format];
    if (!DATASETS.includes(name)) throw new ApiException("not_found", "Unknown dataset");
    const q = c.req.valid("query");
    if (q.limit > EXPORT_MAX_ROWS) {
      throw new ApiException(
        "bad_request",
        `At most ${EXPORT_MAX_ROWS} rows per request; use cursor`,
        {
          maxRows: EXPORT_MAX_ROWS,
        },
      );
    }
    if (q.to <= q.from) throw new ApiException("bad_request", "to must be after from");
    const cursor = parseExportCursor(q.cursor);
    if (cursor === null) throw new ApiException("bad_request", "cursor is <lock_ts>:<round>");
    const now = nowSecs();
    const key = await sha256(
      `${ROLLUP_VERSION}|${name}|${ext}|${q.from}|${q.to}|${q.limit}|${q.cursor ?? ""}`,
    );
    const { indexerCursor, rollupAt, final } = await rangeState(c.env.DB, q.from, q.to, now);
    // A final range only changes on a rebuild; a live one with every new rolled-up event.
    const etag = `"${(final ? key : await sha256(`${key}|${rollupAt}`)).slice(0, 32)}"`;
    const type = ext === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8";
    const dates = `${iso(q.from)}_${iso(q.to)}`;
    const headers: Record<string, string> = {
      etag,
      "cache-control": final ? "public, max-age=86400" : "public, max-age=60",
      "content-type": type,
      "content-disposition": `attachment; filename="safecrack-${name}_${dates}${q.cursor ? `_from-${q.cursor.split(":")[0]}` : ""}_head-${(indexerCursor ?? "none").slice(0, 12)}.${ext}"`,
      "x-indexer-cursor": indexerCursor ?? "",
      "x-data-license": "CC0-1.0",
    };
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);

    await rateLimit(c.env, `export:ip:${ip(c)}`, EXPORTS_PER_IP_PER_MINUTE, 60);
    if (final) {
      const hit = await c.env.DB.prepare(
        "SELECT body, next FROM export_cache WHERE key = ? AND etag = ?",
      )
        .bind(key, etag)
        .first<{ body: string; next: string | null }>();
      if (hit) {
        if (hit.next) headers["x-next-cursor"] = hit.next;
        return c.body(hit.body, 200, headers);
      }
    }
    // EXPORTS_MODE=cached (set when D1 reads pass 80% of the day's free allowance, ADR 0008):
    // only pages already in the cache are served.
    if (c.env.EXPORTS_MODE === "cached") {
      throw new ApiException(
        "upstream_unavailable",
        "Exports are limited to cached ranges right now, try again tomorrow",
        undefined,
        { "retry-after": "3600" },
      );
    }
    await spendBudget(c.env, "exports", EXPORTS_PER_DAY);
    const { body, done } = streamExport(
      c.env.DB,
      { dataset: name, from: q.from, to: q.to, limit: q.limit, cursor: cursor ?? undefined },
      ext,
      { dataset: name, from: q.from, to: q.to, indexerCursor, builtAt: now },
    );
    if (final) {
      c.executionCtx.waitUntil(
        done
          .then(({ text, rows, next }) =>
            text && rows > 0
              ? c.env.DB.batch([
                  c.env.DB.prepare(
                    `INSERT INTO export_cache (key, etag, content_type, body, rows, next, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?)
                     ON CONFLICT(key) DO UPDATE SET etag = excluded.etag, body = excluded.body,
                       rows = excluded.rows, next = excluded.next, created_at = excluded.created_at`,
                  ).bind(key, etag, type, text, rows, next, now),
                  c.env.DB.prepare("DELETE FROM export_cache WHERE created_at < ?").bind(
                    now - 30 * 86_400,
                  ),
                ])
              : undefined,
          )
          .catch(() => {}),
      );
    } else {
      done.catch(() => {});
    }
    return c.body(body, 200, headers);
  },
);

async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const iso = (ts: number) => new Date(ts * 1000).toISOString().slice(0, 10);

/** Column of `poster` in the personal ticket export rows. */
const POSTER_COL = TICKET_COLUMNS.findIndex((col) => col.name === "poster");

/** The signed-in wallet, or null. Unlike requireSession, no session (or an expired one) is fine. */
async function sessionWallet(c: Context<AppBindings>): Promise<string | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const row = await c.env.DB.prepare("SELECT wallet FROM sessions WHERE id = ? AND expires_at > ?")
    .bind(await hashToken(token), nowSecs())
    .first<{ wallet: string }>();
  return row?.wallet ?? null;
}

/** Blank `poster` on tickets whose poster wallet is hidden or private (not the viewer's own). */
async function hidePosters(
  db: D1Database,
  tickets: { poster: string | null }[],
  viewer: string | null,
): Promise<void> {
  const posters = tickets.map((t) => t.poster).filter((p): p is string => !!p && p !== viewer);
  if (!posters.length) return;
  const hidden = await hiddenWallets(db, posters);
  for (const t of tickets) if (t.poster && hidden.has(t.poster)) t.poster = null;
}

/**
 * The indexer head for the reproducibility line, the rollup cursor for live ETags, and whether
 * [from, to) is final: old enough, backfill done, no round in it still open (in rounds or in
 * round_crowd), and no event the job hasn't rolled up yet touching it. Only final ranges are cached for a day. Every check is an index
 * seek; the last reads only the events since the job's cursor (usually a handful).
 */
async function rangeState(db: D1Database, from: number, to: number, now: number) {
  const [cur, open] = await db.batch<Record<string, unknown>>([
    db.prepare(
      "SELECT name, value FROM indexer_cursor WHERE name IN ('head', 'insights_events', 'insights_backfill')",
    ),
    db
      .prepare(
        `SELECT
           EXISTS(SELECT 1 FROM rounds WHERE state = 0 AND lock_ts >= ? AND lock_ts < ?) AS src,
           EXISTS(SELECT 1 FROM round_crowd WHERE state = 0 AND lock_ts >= ? AND lock_ts < ?) AS roll,
           EXISTS(SELECT 1 FROM chain_events e JOIN rounds r ON r.address = e.round
                  WHERE e.rowid > COALESCE((SELECT CAST(value AS INTEGER) FROM indexer_cursor
                                            WHERE name = 'insights_events'), 0)
                    AND r.lock_ts >= ? AND r.lock_ts < ?) AS pending`,
      )
      .bind(from, to, from, to, from, to),
  ]);
  const m = new Map(
    ((cur?.results ?? []) as { name: string; value: string | null }[]).map((r) => [
      r.name,
      r.value,
    ]),
  );
  const o = ((open?.results ?? [])[0] ?? {}) as Record<string, number>;
  const final =
    to <= now - FINAL_AFTER_SECS &&
    m.get("insights_backfill") === "~done" &&
    !o.src &&
    !o.roll &&
    !o.pending;
  return {
    indexerCursor: m.get("head") ?? null,
    rollupAt: m.get("insights_events") ?? "",
    final,
  };
}
