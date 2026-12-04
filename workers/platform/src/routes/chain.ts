// Owned by workstream: indexer. Read-model API plus the indexer's internal endpoints.
//
// Pagination (every list): `?limit=1..100` (default 20) and `?cursor=<opaque>`.
// Response: `{ items: [...], nextCursor: string | null }`. Pass `nextCursor` back as `cursor`
// to get the next page; null means there are no more. Cursors are opaque base64url strings.
// u64 amounts (base units of play-USDC, 6 decimals) are decimal strings.
import { type Context, Hono } from "hono";
import { applyTransactions } from "../indexer/apply";
import { decodeTransaction, isRawTx, touchesProgram } from "../indexer/decode";
import { publish } from "../indexer/publish";
import { reconcile } from "../indexer/reconcile";
import { accountsRpc, httpRpc } from "../indexer/rpc";
import { readCursor, resetReadModel, syncStep } from "../indexer/sync";
import type { AppBindings } from "../lib/env";
import { errorResponse } from "../lib/errors";
import { log } from "../lib/log";

export const chainRoutes = new Hono<AppBindings>();

const STATES = ["open", "settled", "void"] as const;
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const u64 = (v: number | null) => (v === null ? null : String(v));

function limitOf(c: Context<AppBindings>): number | null {
  const raw = c.req.query("limit");
  if (raw === undefined) return 20;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 100 ? n : null;
}

function encodeCursor(key: [number, string]): string {
  return btoa(JSON.stringify(key)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** undefined = no cursor given, null = malformed. */
function decodeCursor(c: Context<AppBindings>): [number, string] | undefined | null {
  const raw = c.req.query("cursor");
  if (!raw) return undefined;
  try {
    const v = JSON.parse(atob(raw.replace(/-/g, "+").replace(/_/g, "/")));
    if (Array.isArray(v) && typeof v[0] === "number" && typeof v[1] === "string") {
      return [v[0], v[1]];
    }
  } catch {}
  return null;
}

interface RoundRow {
  address: string;
  pool: string;
  round_id: number;
  lock_ts: number | null;
  end_ts: number | null;
  state: number;
  result_mask: number | null;
  pot: number | null;
  paid_score: number | null;
  winners: number | null;
  share: number | null;
  carry_after: number | null;
  tickets: number;
  stakes: number;
  pick_counts: string;
  opened_sig: string | null;
  opened_at: number | null;
  closed_sig: string | null;
  closed_at: number | null;
}

function vault(r: RoundRow) {
  return {
    address: r.address,
    pool: r.pool,
    roundId: String(r.round_id),
    state: STATES[r.state] ?? "open",
    lockTs: r.lock_ts,
    endTs: r.end_ts,
    tickets: r.tickets,
    stakes: u64(r.stakes),
    pot: u64(r.pot),
    resultMask: r.result_mask,
    paidScore: r.paid_score,
    winners: r.winners,
    share: u64(r.share),
    carryAfter: u64(r.carry_after),
    pickCounts: JSON.parse(r.pick_counts) as number[],
    openedSig: r.opened_sig,
    openedAt: r.opened_at,
    closedSig: r.closed_sig,
    closedAt: r.closed_at,
  };
}

// GET /vaults?state=open|settled|void&pool=<address>&limit&cursor — newest lock time first.
chainRoutes.get("/vaults", async (c) => {
  const limit = limitOf(c);
  const cursor = decodeCursor(c);
  const state = c.req.query("state");
  const pool = c.req.query("pool");
  const stateIdx = state === undefined ? -1 : STATES.indexOf(state as (typeof STATES)[number]);
  if (limit === null || cursor === null || (state !== undefined && stateIdx < 0)) {
    return errorResponse(c, "bad_request", "Bad limit, cursor or state");
  }
  if (pool !== undefined && !WALLET.test(pool)) return errorResponse(c, "bad_request", "Bad pool");
  const where = ["lock_ts IS NOT NULL"];
  const params: (string | number)[] = [];
  if (stateIdx >= 0) {
    where.push("state = ?");
    params.push(stateIdx);
  }
  if (pool) {
    where.push("pool = ?");
    params.push(pool);
  }
  if (cursor) {
    where.push("(lock_ts < ? OR (lock_ts = ? AND address < ?))");
    params.push(cursor[0], cursor[0], cursor[1]);
  }
  const rows = await c.env.DB.prepare(
    `SELECT * FROM rounds WHERE ${where.join(" AND ")} ORDER BY lock_ts DESC, address DESC LIMIT ?`,
  )
    .bind(...params, limit + 1)
    .all<RoundRow>();
  const page = rows.results.slice(0, limit);
  const last = page[page.length - 1];
  return c.json({
    items: page.map(vault),
    nextCursor:
      rows.results.length > limit && last
        ? encodeCursor([last.lock_ts as number, last.address])
        : null,
  });
});

// GET /vaults/:id — a Round address, or a numeric round id (add ?pool= when several pools have it).
chainRoutes.get("/vaults/:id", async (c) => {
  const id = c.req.param("id");
  const pool = c.req.query("pool");
  let rows: RoundRow[];
  if (/^\d{1,19}$/.test(id)) {
    const q = pool
      ? c.env.DB.prepare("SELECT * FROM rounds WHERE round_id = ? AND pool = ?").bind(
          Number(id),
          pool,
        )
      : c.env.DB.prepare("SELECT * FROM rounds WHERE round_id = ? LIMIT 5").bind(Number(id));
    rows = (await q.all<RoundRow>()).results;
  } else if (WALLET.test(id)) {
    rows = (
      await c.env.DB.prepare("SELECT * FROM rounds WHERE address = ?").bind(id).all<RoundRow>()
    ).results;
  } else {
    return errorResponse(c, "bad_request", "Use a round address or a numeric round id");
  }
  if (rows.length > 1) {
    return errorResponse(c, "conflict", "Several pools have this round id; add ?pool=", {
      pools: rows.map((r) => r.pool),
    });
  }
  const r = rows[0];
  if (!r) return errorResponse(c, "not_found", "Vault not found");
  const prices = await c.env.DB.prepare(
    "SELECT phase, feed, price, expo, publish_ts FROM price_snapshots WHERE round = ? ORDER BY phase, feed",
  )
    .bind(r.address)
    .all<{ phase: number; feed: number; price: string; expo: number; publish_ts: number }>();
  const point = (p: (typeof prices.results)[number]) => ({
    feed: p.feed,
    price: p.price,
    expo: p.expo,
    publishTs: p.publish_ts,
  });
  return c.json({
    ...vault(r),
    prices: {
      start: prices.results.filter((p) => p.phase === 0).map(point),
      end: prices.results.filter((p) => p.phase === 1).map(point),
    },
  });
});

interface TicketRow {
  address: string;
  round: string;
  pool: string;
  round_id: number | null;
  owner: string;
  picks: number;
  poster: string | null;
  entry_sig: string;
  entry_slot: number;
  entry_at: number | null;
  claim_sig: string | null;
  claimed_at: number | null;
  payout_owner: number | null;
  payout_poster: number | null;
  outcome: string | null;
}

// GET /players/:wallet/tickets?limit&cursor — newest first.
chainRoutes.get("/players/:wallet/tickets", async (c) => {
  const wallet = c.req.param("wallet");
  const limit = limitOf(c);
  const cursor = decodeCursor(c);
  if (!WALLET.test(wallet)) return errorResponse(c, "bad_request", "Bad wallet address");
  if (limit === null || cursor === null)
    return errorResponse(c, "bad_request", "Bad limit or cursor");
  const after = cursor ? "AND (t.entry_slot < ? OR (t.entry_slot = ? AND t.address < ?))" : "";
  const rows = await c.env.DB.prepare(
    `SELECT t.*, r.round_id FROM tickets t LEFT JOIN rounds r ON r.address = t.round
     WHERE t.owner = ? AND t.entry_slot IS NOT NULL ${after}
     ORDER BY t.entry_slot DESC, t.address DESC LIMIT ?`,
  )
    .bind(wallet, ...(cursor ? [cursor[0], cursor[0], cursor[1]] : []), limit + 1)
    .all<TicketRow>();
  const page = rows.results.slice(0, limit);
  const last = page[page.length - 1];
  return c.json({
    items: page.map((t) => ({
      address: t.address,
      round: t.round,
      pool: t.pool,
      roundId: t.round_id === null ? null : String(t.round_id),
      owner: t.owner,
      picks: t.picks,
      poster: t.poster,
      entrySig: t.entry_sig,
      entryAt: t.entry_at,
      claimSig: t.claim_sig,
      claimedAt: t.claimed_at,
      payout: { owner: u64(t.payout_owner), poster: u64(t.payout_poster) },
      outcome: t.outcome ?? "pending",
    })),
    nextCursor:
      rows.results.length > limit && last ? encodeCursor([last.entry_slot, last.address]) : null,
  });
});

// GET /players/:wallet/summary — counts only (stats math is Wave 2).
chainRoutes.get("/players/:wallet/summary", async (c) => {
  const wallet = c.req.param("wallet");
  if (!WALLET.test(wallet)) return errorResponse(c, "bad_request", "Bad wallet address");
  const s = await c.env.DB.prepare(
    `SELECT COUNT(*) AS tickets, COUNT(DISTINCT t.round) AS vaults,
       COALESCE(SUM(t.outcome = 'won'), 0) AS won, COALESCE(SUM(t.outcome = 'lost'), 0) AS lost,
       COALESCE(SUM(t.outcome = 'refunded'), 0) AS refunded,
       COALESCE(SUM(t.outcome IS NULL), 0) AS pending,
       COALESCE(SUM(p.stake), 0) AS staked, COALESCE(SUM(t.payout_owner), 0) AS paid,
       MIN(t.entry_at) AS first_at, MAX(t.entry_at) AS last_at
     FROM tickets t LEFT JOIN pools p ON p.address = t.pool
     WHERE t.owner = ? AND t.entry_slot IS NOT NULL`,
  )
    .bind(wallet)
    .first<Record<string, number | null>>();
  const tails = await c.env.DB.prepare(
    "SELECT COUNT(*) AS tailed, COALESCE(SUM(payout_poster), 0) AS earned FROM tickets WHERE poster = ?",
  )
    .bind(wallet)
    .first<{ tailed: number; earned: number }>();
  return c.json({
    wallet,
    tickets: s?.tickets ?? 0,
    vaults: s?.vaults ?? 0,
    won: s?.won ?? 0,
    lost: s?.lost ?? 0,
    refunded: s?.refunded ?? 0,
    pending: s?.pending ?? 0,
    staked: String(s?.staked ?? 0),
    paid: String(s?.paid ?? 0),
    firstTicketAt: s?.first_at ?? null,
    lastTicketAt: s?.last_at ?? null,
    tailedBy: tails?.tailed ?? 0,
    posterEarnings: String(tails?.earned ?? 0),
  });
});

// GET /indexer/status — how far the indexer got, and what it holds (no secrets).
chainRoutes.get("/indexer/status", async (c) => {
  const db = c.env.DB;
  const counts = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM pools) AS pools,
         (SELECT COUNT(*) FROM rounds) AS rounds,
         (SELECT COUNT(*) FROM rounds WHERE state = 1) AS settled,
         (SELECT COUNT(*) FROM rounds WHERE state = 2) AS voided,
         (SELECT COUNT(*) FROM tickets WHERE entry_slot IS NOT NULL) AS tickets,
         (SELECT COUNT(*) FROM tickets WHERE claim_sig IS NOT NULL) AS claims,
         (SELECT COALESCE(SUM(payout_owner + payout_poster), 0) FROM tickets) AS paid,
         (SELECT COUNT(*) FROM indexed_txs) AS transactions,
         (SELECT MAX(slot) FROM indexed_txs) AS last_slot`,
    )
    .first<Record<string, number | null>>();
  const reconcileRow = await db
    .prepare("SELECT value FROM indexer_cursor WHERE name = 'reconcile'")
    .first<{ value: string }>();
  // Per source, so a webhook that went quiet (Helius disables failing ones) shows up here.
  const bySource = await db
    .prepare(
      "SELECT source, COUNT(*) AS transactions, MAX(slot) AS last_slot FROM indexed_txs GROUP BY source",
    )
    .all<{ source: string; transactions: number; last_slot: number }>();
  return c.json({
    cursor: await readCursor(db),
    counts: { ...counts, paid: String(counts?.paid ?? 0) },
    sources: Object.fromEntries(
      bySource.results.map((r) => [
        r.source,
        { transactions: r.transactions, lastSlot: r.last_slot },
      ]),
    ),
    lastReconcile: reconcileRow ? JSON.parse(reconcileRow.value) : null,
  });
});

// ---------- internal ----------

async function sameSecret(
  given: string | undefined,
  expected: string | undefined,
): Promise<boolean> {
  if (!expected || given === undefined) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

// POST /internal/helius — Helius raw webhook. Helius sends the webhook's `authHeader` value
// verbatim in the Authorization header. Body: an array of getTransaction-shaped objects.
chainRoutes.post("/internal/helius", async (c) => {
  if (!(await sameSecret(c.req.header("authorization"), c.env.HELIUS_WEBHOOK_SECRET))) {
    return errorResponse(c, "unauthorized", "Bad webhook secret");
  }
  const body = await c.req.json().catch(() => null);
  if (!Array.isArray(body))
    return errorResponse(c, "bad_request", "Expected an array of transactions");
  const txs = body
    .filter((t) => isRawTx(t) && touchesProgram(t, c.env.PROGRAM_ID))
    .map((t) => decodeTransaction(t, c.env.PROGRAM_ID));
  // A failure here returns 500, so Helius retries; the cron poll catches anything still missed.
  const res = await applyTransactions(c.env.DB, txs, "webhook");
  c.executionCtx.waitUntil(publish(c.env, res.newEvents));
  log("info", "indexer.webhook", {
    received: body.length,
    applied: res.applied,
    events: res.newEvents.length,
  });
  return c.json({ received: body.length, applied: res.applied, skipped: res.skipped });
});

const admin = new Hono<AppBindings>();
admin.use("*", async (c, next) => {
  const auth = c.req.header("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : undefined;
  if (!(await sameSecret(token, c.env.INDEXER_ADMIN_SECRET))) {
    return errorResponse(c, "unauthorized", "Bad admin token");
  }
  await next();
});

// POST /internal/indexer/reset — empty the read model (the schema stays).
admin.post("/reset", async (c) => {
  await resetReadModel(c.env.DB);
  return c.json({ ok: true });
});

// POST /internal/indexer/ingest { txs: RawTx[] } — apply transactions fetched elsewhere
// (scripts/reindex.mjs). Recorded as backfill: nothing is published.
admin.post("/ingest", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { txs?: unknown[] } | null;
  if (!Array.isArray(body?.txs) || body.txs.length > 100) {
    return errorResponse(c, "bad_request", "Expected { txs: [...] } with at most 100 items");
  }
  const txs = body.txs.filter(isRawTx).map((t) => decodeTransaction(t, c.env.PROGRAM_ID));
  const res = await applyTransactions(c.env.DB, txs, "backfill");
  return c.json({
    applied: res.applied,
    skipped: res.skipped,
    invalid: body.txs.length - txs.length,
  });
});

// POST /internal/indexer/cursor { head, backfillDone } — where the cron's forward poll resumes.
admin.post("/cursor", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    head?: string;
    backfillDone?: boolean;
  } | null;
  if (!body?.head || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(body.head)) {
    return errorResponse(c, "bad_request", "Expected { head: <signature> }");
  }
  const now = Math.floor(Date.now() / 1000);
  const put = (name: string, value: string) =>
    c.env.DB.prepare(
      `INSERT INTO indexer_cursor (name, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(name, value, now);
  await c.env.DB.batch([
    put("head", body.head),
    put("backfill_before", body.head),
    put("backfill_done", body.backfillDone === false ? "0" : "1"),
  ]);
  return c.json({ cursor: await readCursor(c.env.DB) });
});

// GET /internal/indexer/addresses — every pool and round address, for /verify.
admin.get("/addresses", async (c) => {
  const pools = await c.env.DB.prepare("SELECT address FROM pools").all<{ address: string }>();
  const rounds = await c.env.DB.prepare("SELECT address FROM rounds").all<{ address: string }>();
  return c.json({
    pools: pools.results.map((r) => r.address),
    rounds: rounds.results.map((r) => r.address),
  });
});

// POST /internal/indexer/verify { accounts: { <address>: <base64 data> | null } } — compare
// every round and pool with account data read elsewhere (Node), and repair chain-owned fields.
admin.post("/verify", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    accounts?: Record<string, string | null>;
  } | null;
  if (!body?.accounts || typeof body.accounts !== "object") {
    return errorResponse(c, "bad_request", "Expected { accounts: { address: base64 } }");
  }
  return c.json(await reconcile(c.env.DB, accountsRpc(body.accounts), { all: true }));
});

// POST /internal/indexer/step { maxTx?, backfill? } and /reconcile — the cron's work, on demand.
// Both need the RPC_URL secret (Helius); public devnet refuses requests from Workers.
admin.post("/step", async (c) => {
  if (!c.env.RPC_URL) return errorResponse(c, "upstream_unavailable", "RPC_URL is not set");
  const body = (await c.req.json().catch(() => ({}))) as { maxTx?: number; backfill?: boolean };
  const maxTx = Math.min(Math.max(Number(body.maxTx) || 20, 1), 40);
  const step = await syncStep(
    { db: c.env.DB, rpc: httpRpc(c.env.RPC_URL), programId: c.env.PROGRAM_ID },
    { maxTx, backfill: body.backfill !== false },
  );
  c.executionCtx.waitUntil(publish(c.env, step.newEvents));
  return c.json({ ...step, newEvents: step.newEvents.length });
});

admin.post("/reconcile", async (c) => {
  if (!c.env.RPC_URL) return errorResponse(c, "upstream_unavailable", "RPC_URL is not set");
  return c.json(await reconcile(c.env.DB, httpRpc(c.env.RPC_URL)));
});

chainRoutes.route("/internal/indexer", admin);
