// Owned by workstream: profiles-stats. Public profiles, profile cards, personal stats, and the
// stats rebuild.
//
// Reads are precomputed rows: a profile is one D1 round trip (profiles + player_stats), stats is
// the stored summary JSON, the daily series reads at most 90 player_stats_daily rows, and history
// pages through tickets by owner (same cursor shape as the indexer's /players/:wallet/tickets).
// Nothing here aggregates over `tickets` on a request. Cards are many wallets in one round trip
// (src/profiles/cards.ts).
//
// Privacy (docs/research/profile-privacy-public-chains.md): a private profile is a 404 to
// everyone but its owner. A hidden wallet is left out of the profile, by-wallet lookups of it
// are a 404 to others. History and chain-derived stats stay private to the owner.
// Tickets stay public on chain either way; the app says so.
//
// FEATURE_PROFILES=off (Worker var) turns every /profiles route into a 404.
import {
  callResults,
  LEGS,
  type ProfileCard,
  profileUpdateSchema,
  ROUND_SETTLED,
  ROUND_VOID,
  ticketScore,
} from "@safecrack/shared";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { requireSession, SESSION_COOKIE } from "../auth/session";
import type { AppBindings } from "../lib/env";
import { ApiException, errorResponse } from "../lib/errors";
import { describeRoute } from "../lib/openapi";
import { localLimit, rateLimit } from "../lib/rate-limit";
import { jsonBody, queryParams } from "../lib/validate";
import { cardFor, getProfileCards } from "../profiles/cards";
import { drain, rebuildStats } from "../profiles/rollup";
import { emptySections, loadSections } from "../profiles/sections";
import {
  canView,
  canViewChainActivity,
  ensureProfile,
  forget,
  publicProfile,
  type Target,
  targetByHandle,
  targetByWallet,
  updateProfile,
} from "../profiles/store";
import type { StatsSummary } from "../profiles/summary";

export const profileRoutes = new Hono<AppBindings>();

const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const nowSecs = () => Math.floor(Date.now() / 1000);

profileRoutes.use("/profiles/*", async (c, next) => {
  if (c.env.FEATURE_PROFILES !== "on") return errorResponse(c, "not_found", "Route not found");
  c.header("cache-control", "private, no-store");
  await next();
});
profileRoutes.use("/profiles", async (c, next) => {
  if (c.env.FEATURE_PROFILES !== "on") return errorResponse(c, "not_found", "Route not found");
  c.header("cache-control", "private, no-store");
  await next();
});

/** Sets c.var.wallet when a valid session cookie is present; never rejects. */
const optionalSession: MiddlewareHandler<AppBindings> = async (c, next) => {
  if (!getCookie(c, SESSION_COOKIE)) return next();
  let inner = false;
  try {
    await requireSession(c, async () => {
      inner = true;
      await next();
    });
  } catch (err) {
    if (!inner && err instanceof ApiException && err.code === "unauthorized") return next();
    throw err;
  }
};

const notFound = () => new ApiException("not_found", "Profile not found");

/** The profile a public route is about, or a 404 when it doesn't exist or isn't visible. */
async function resolve(c: Context<AppBindings>): Promise<Target> {
  const viewer = c.get("wallet");
  const wallet = c.req.param("wallet");
  const handle = c.req.param("handle");
  let t: Target | null = null;
  if (wallet !== undefined) {
    if (!WALLET.test(wallet)) throw new ApiException("bad_request", "Bad wallet address");
    t = await targetByWallet(c.env.DB, wallet);
    // Looking a hidden wallet up by address would undo hiding it.
    if (t && !canViewChainActivity(t, viewer)) t = null;
  } else if (handle !== undefined) {
    t = await targetByHandle(c.env.DB, handle);
  }
  if (!t || !canView(t, viewer)) throw notFound();
  return t;
}

/** The signed-in player's own profile row (created on first use). */
async function self(c: Context<AppBindings>): Promise<Target> {
  const wallet = c.get("wallet") as string;
  const existing = await targetByWallet(c.env.DB, wallet);
  if (existing?.profile) return existing;
  await ensureProfile(c.env.DB, wallet, nowSecs());
  forget(wallet);
  return (await targetByWallet(c.env.DB, wallet)) as Target;
}

async function profileJson(c: Context<AppBindings>, t: Target) {
  const viewer = c.get("wallet");
  return {
    profile: publicProfile(t, viewer),
    sections: canViewChainActivity(t, viewer)
      ? await loadSections(c.env, t.wallet)
      : emptySections(),
  };
}

function statsJson(c: Context<AppBindings>, t: Target) {
  const stats = canViewChainActivity(t, c.get("wallet")) ? t.stats : null;
  return {
    stats: stats ? (JSON.parse(stats.summary) as StatsSummary) : null,
    updatedAt: stats?.updated_at ?? null,
  };
}

// --- series ----------------------------------------------------------------------------------

const SeriesQuery = z.object({
  metric: z.enum(["accuracy", "tickets", "calls", "correct"]).default("accuracy"),
  period: z.enum(["day", "week"]).default("day"),
  /** Days (period=day, max 90) or weeks (period=week, max 52) back from today. */
  span: z.coerce.number().int().min(1).max(90).optional(),
});
type SeriesQuery = z.infer<typeof SeriesQuery>;

const dayStr = (secs: number) => new Date(secs * 1000).toISOString().slice(0, 10);

async function seriesJson(c: Context<AppBindings>, t: Target, q: SeriesQuery) {
  if (!canViewChainActivity(t, c.get("wallet"))) {
    return { metric: q.metric, period: q.period, points: [] };
  }
  const value = (correct: number, calls: number, tickets: number) =>
    q.metric === "accuracy"
      ? calls
        ? Math.round((correct / calls) * 100)
        : null
      : q.metric === "tickets"
        ? tickets
        : q.metric === "calls"
          ? calls
          : correct;
  if (q.period === "week") {
    const weeks = t.stats ? (JSON.parse(t.stats.summary) as StatsSummary).weekly : [];
    const span = Math.min(q.span ?? 12, 52);
    return {
      metric: q.metric,
      period: q.period,
      points: weeks.slice(-span).map((w) => ({
        t: w.week,
        value: value(w.correct, w.total, w.tickets ?? w.total / LEGS),
        correct: w.correct,
        calls: w.total,
      })),
    };
  }
  const span = q.span ?? 30;
  const today = nowSecs();
  const from = dayStr(today - (span - 1) * 86_400);
  const rows = (
    await c.env.DB.prepare(
      "SELECT day, tickets, calls, correct FROM player_stats_daily WHERE wallet = ? AND day >= ? ORDER BY day",
    )
      .bind(t.wallet, from)
      .all<{ day: string; tickets: number; calls: number; correct: number }>()
  ).results;
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const points = Array.from({ length: span }, (_, i) => {
    const day = dayStr(today - (span - 1 - i) * 86_400);
    const r = byDay.get(day);
    return {
      t: day,
      value: r ? value(r.correct, r.calls, r.tickets) : q.metric === "accuracy" ? null : 0,
      correct: r?.correct ?? 0,
      calls: r?.calls ?? 0,
    };
  });
  return { metric: q.metric, period: q.period, points };
}

// --- history ---------------------------------------------------------------------------------

const HistoryQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(200).optional(),
});

function encodeCursor(key: [number, string]): string {
  return btoa(JSON.stringify(key)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeCursor(raw: string | undefined): [number, string] | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(atob(raw.replace(/-/g, "+").replace(/_/g, "/")));
    if (Array.isArray(v) && typeof v[0] === "number" && typeof v[1] === "string")
      return [v[0], v[1]];
  } catch {}
  throw new ApiException("bad_request", "Bad cursor");
}

interface HistoryRow {
  address: string;
  round: string;
  picks: number;
  entry_sig: string;
  entry_slot: number;
  entry_at: number | null;
  claim_sig: string | null;
  payout_owner: number | null;
  outcome: string | null;
  round_id: number | null;
  state: number | null;
  result_mask: number | null;
  lock_ts: number | null;
}

async function historyJson(c: Context<AppBindings>, t: Target, q: z.infer<typeof HistoryQuery>) {
  if (!canViewChainActivity(t, c.get("wallet"))) return { items: [], nextCursor: null };
  const cursor = decodeCursor(q.cursor);
  const rows = (
    await c.env.DB.prepare(
      `SELECT t.address, t.round, t.picks, t.entry_sig, t.entry_slot, t.entry_at, t.claim_sig,
         t.payout_owner, t.outcome, r.round_id, r.state, r.result_mask, r.lock_ts
       FROM tickets t LEFT JOIN rounds r ON r.address = t.round
       WHERE t.owner = ? AND t.entry_slot IS NOT NULL
         ${cursor ? "AND (t.entry_slot < ? OR (t.entry_slot = ? AND t.address < ?))" : ""}
       ORDER BY t.entry_slot DESC, t.address DESC LIMIT ?`,
    )
      .bind(t.wallet, ...(cursor ? [cursor[0], cursor[0], cursor[1]] : []), q.limit + 1)
      .all<HistoryRow>()
  ).results;
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => {
      const settled = r.state === ROUND_SETTLED && r.result_mask !== null;
      return {
        round: r.round,
        roundId: r.round_id === null ? null : String(r.round_id),
        lockTs: r.lock_ts,
        entryAt: r.entry_at,
        picks: r.picks,
        state: r.state === ROUND_VOID ? "void" : settled ? "settled" : "open",
        resultMask: settled ? r.result_mask : null,
        score: settled ? ticketScore(r.picks, r.result_mask as number) : null,
        results: settled ? callResults(r.picks, r.result_mask as number) : null,
        outcome: r.outcome ?? "pending",
        payout: r.payout_owner === null ? null : String(r.payout_owner),
        ticket: r.address,
        entrySig: r.entry_sig,
        claimSig: r.claim_sig,
      };
    }),
    nextCursor:
      rows.length > q.limit && last ? encodeCursor([last.entry_slot, last.address]) : null,
  };
}

/** Public reads: a per-isolate speed bump per IP (no Durable Object hit per read). */
export const PUBLIC_READS_PER_MINUTE = 120;
const readLimit: MiddlewareHandler<AppBindings> = async (c, next) => {
  localLimit(
    `profiles:ip:${c.req.header("cf-connecting-ip") ?? "local"}`,
    PUBLIC_READS_PER_MINUTE,
    60,
  );
  await next();
};

describeRoute({
  method: "get",
  path: "/api/v1/profiles/me",
  summary: "Your profile (created on first use)",
  tags: ["profiles"],
  auth: true,
});
profileRoutes.get("/profiles/me", requireSession, async (c) =>
  c.json(await profileJson(c, await self(c))),
);

describeRoute({
  method: "put",
  path: "/api/v1/profiles/me",
  summary: "Edit your profile",
  tags: ["profiles"],
  body: profileUpdateSchema,
  auth: true,
});
profileRoutes.put("/profiles/me", requireSession, jsonBody(profileUpdateSchema), async (c) => {
  const wallet = c.get("wallet") as string;
  await rateLimit(
    c.env,
    `profile-edit:${wallet}`,
    20,
    3600,
    "Too many profile edits, try again later",
  );
  await updateProfile(c.env.DB, wallet, c.req.valid("json"), nowSecs());
  return c.json(await profileJson(c, await self(c)));
});

describeRoute({
  method: "get",
  path: "/api/v1/profiles/me/stats",
  summary: "Your statistics",
  tags: ["profiles"],
  auth: true,
});
profileRoutes.get("/profiles/me/stats", requireSession, async (c) =>
  c.json(statsJson(c, await self(c))),
);
profileRoutes.get(
  "/profiles/me/stats/series",
  requireSession,
  queryParams(SeriesQuery),
  async (c) => c.json(await seriesJson(c, await self(c), c.req.valid("query"))),
);
profileRoutes.get("/profiles/me/history", requireSession, queryParams(HistoryQuery), async (c) =>
  c.json(await historyJson(c, await self(c), c.req.valid("query"))),
);

// --- cards -------------------------------------------------------------------------------------

const CardsQuery = z.object({
  /** Comma-separated wallets, up to 50. */
  wallets: z
    .string()
    .transform((s) => s.split(",").filter(Boolean))
    .pipe(z.array(z.string().regex(WALLET, "Bad wallet address")).min(1).max(50)),
});

describeRoute({
  method: "get",
  path: "/api/v1/profiles/cards",
  summary: "Profile cards for up to 50 wallets",
  tags: ["profiles"],
  query: CardsQuery,
});
// Registered before /profiles/:handle so "cards" isn't read as a handle (it's reserved anyway).
profileRoutes.get(
  "/profiles/cards",
  readLimit,
  optionalSession,
  queryParams(CardsQuery),
  async (c) => {
    const viewer = c.get("wallet");
    const found = await getProfileCards(c.env, c.req.valid("query").wallets, viewer);
    const cards: Record<string, ProfileCard> = {};
    for (const [wallet, card] of found) {
      // The caller named the wallet, so a card with a handle would tie a hidden wallet to it.
      cards[wallet] = card.walletHidden && wallet !== viewer ? cardFor(wallet, null) : card;
    }
    return c.json({ cards });
  },
);

for (const base of ["/profiles/by-wallet/:wallet", "/profiles/:handle"]) {
  const doc = base.replace(":wallet", "{wallet}").replace(":handle", "{handle}");
  describeRoute({
    method: "get",
    path: `/api/v1${doc}`,
    summary: "Public profile",
    tags: ["profiles"],
  });
  describeRoute({
    method: "get",
    path: `/api/v1${doc}/stats`,
    summary: "Player statistics",
    tags: ["profiles"],
  });
  describeRoute({
    method: "get",
    path: `/api/v1${doc}/stats/series`,
    summary: "Stats over time",
    tags: ["profiles"],
    query: SeriesQuery,
  });
  describeRoute({
    method: "get",
    path: `/api/v1${doc}/history`,
    summary: "Ticket history",
    tags: ["profiles"],
    query: HistoryQuery,
  });
  profileRoutes.get(base, readLimit, optionalSession, async (c) =>
    c.json(await profileJson(c, await resolve(c))),
  );
  profileRoutes.get(`${base}/stats`, readLimit, optionalSession, async (c) =>
    c.json(statsJson(c, await resolve(c))),
  );
  profileRoutes.get(
    `${base}/stats/series`,
    readLimit,
    optionalSession,
    queryParams(SeriesQuery),
    async (c) => c.json(await seriesJson(c, await resolve(c), c.req.valid("query"))),
  );
  profileRoutes.get(
    `${base}/history`,
    readLimit,
    optionalSession,
    queryParams(HistoryQuery),
    async (c) => c.json(await historyJson(c, await resolve(c), c.req.valid("query"))),
  );
}

// --- internal: rebuild ------------------------------------------------------------------------

async function sameSecret(given: string | undefined, expected: string | undefined) {
  if (!expected || given === undefined) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

const admin = new Hono<AppBindings>();
admin.use("*", async (c, next) => {
  const auth = c.req.header("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : undefined;
  if (!(await sameSecret(token, c.env.INDEXER_ADMIN_SECRET))) {
    return errorResponse(c, "unauthorized", "Bad admin token");
  }
  await next();
});

const StepsQuery = z.object({ steps: z.coerce.number().int().min(1).max(20).default(10) });

// POST /internal/profiles/rebuild?steps= — empty the stats tables and rebuild from the read
// model (scripts/rebuild-stats.mjs). Keep the legacy query parameter, but run at most one
// bounded step per HTTP invocation so an admin request cannot exhaust the shared D1 quota.
admin.post("/rebuild", queryParams(StepsQuery), async (c) =>
  c.json(await rebuildStats(c.env.DB, nowSecs(), 1)),
);
// POST /internal/profiles/step?steps= — the client can repeat this bounded step until done.
admin.post("/step", queryParams(StepsQuery), async (c) =>
  c.json(await drain(c.env.DB, nowSecs(), 1)),
);
profileRoutes.route("/internal/profiles", admin);
