// Owned by workstream: indexer. Read-model API plus the indexer's internal endpoints.
//
// Pagination (every list): `?limit=1..100` (default 20) and `?cursor=<opaque>`.
// Response: `{ items: [...], nextCursor: string | null }`. Pass `nextCursor` back as `cursor`
// to get the next page; null means there are no more. Cursors are opaque base64url strings.
// u64 amounts (base units of play-USDC, 6 decimals) are decimal strings.
import { matchesEither } from "../security/rotation";
import { type Context, Hono } from "hono";
import { applyTransactions, chunks } from "../indexer/apply";
import { decodeTransaction, isRawTx, type RawTx, touchesProgram } from "../indexer/decode";
import { publish } from "../indexer/publish";
import { reconcile } from "../indexer/reconcile";
import { accountsRpc, httpRpc, RpcError } from "../indexer/rpc";
import { readCursor, resetReadModel, syncStep } from "../indexer/sync";
import type { AppBindings } from "../lib/env";
import { errorResponse } from "../lib/errors";
import { log } from "../lib/log";

export const chainRoutes = new Hono<AppBindings>();

const STATES = ["open", "settled", "void"] as const;
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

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
  round_id: number | null;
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
  stakes: number; // computed by ROUND_SELECT
  pick_counts: string;
  opened_sig: string | null;
  opened_at: number | null;
  closed_sig: string | null;
  closed_at: number | null;
}

/** Round columns plus `stakes` (tickets x the pool's stake), computed when read. */
const ROUND_SELECT = `SELECT *, tickets * COALESCE((SELECT stake FROM pools WHERE pools.address = rounds.pool), 0) AS stakes FROM rounds`;

function vault(r: RoundRow) {
  return {
    address: r.address,
    pool: r.pool,
    roundId: r.round_id === null ? null : String(r.round_id),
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
    `${ROUND_SELECT} WHERE ${where.join(" AND ")} ORDER BY lock_ts DESC, address DESC LIMIT ?`,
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
      ? c.env.DB.prepare(`${ROUND_SELECT} WHERE round_id = ? AND pool = ?`).bind(Number(id), pool)
      : c.env.DB.prepare(`${ROUND_SELECT} WHERE round_id = ? LIMIT 5`).bind(Number(id));
    rows = (await q.all<RoundRow>()).results;
  } else if (WALLET.test(id)) {
    rows = (await c.env.DB.prepare(`${ROUND_SELECT} WHERE address = ?`).bind(id).all<RoundRow>())
      .results;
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

/**
 * Webhook: transactions applied per request. Measured (research note): a cold isolate spends
 * ~6 ms on its first transaction and ~0.3 ms on each after, so 10 stays near 9.5 ms.
 */
export const WEBHOOK_MAX_TXS = 10;
const WEBHOOK_MAX_BYTES = 1_000_000;
const ADMIN_MAX_BYTES = 2_000_000;

/**
 * Parse a JSON body of at most `max` bytes. Checks Content-Length first, so an oversized body
 * isn't read at all; then the real size, for bodies sent without one.
 */
async function jsonBody(
  c: Context<AppBindings>,
  max: number,
): Promise<{ ok: true; value: unknown } | { ok: false; tooLarge: boolean }> {
  const declared = Number(c.req.header("content-length") ?? 0);
  if (declared > max) return { ok: false, tooLarge: true };
  const text = await c.req.text();
  if (text.length > max) return { ok: false, tooLarge: true };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, tooLarge: false };
  }
}

const tooLarge = (c: Context<AppBindings>, max: number) =>
  c.json({ error: { code: "payload_too_large", message: `Body over ${max} bytes` } }, 413);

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
// At most WEBHOOK_MAX_TXS new transactions are applied per request, to stay inside the CPU
// limit. If a delivery holds more, the rest is left for Helius's retry (503): the applied
// ones are skipped then, so each retry gets further, and the cron poll catches what's left.
chainRoutes.post("/internal/helius", async (c) => {
  if (
    !(await matchesEither(
      c.req.header("authorization"),
      c.env.HELIUS_WEBHOOK_SECRET,
      c.env.HELIUS_WEBHOOK_SECRET_PREVIOUS,
    ))
  ) {
    return errorResponse(c, "unauthorized", "Bad webhook secret");
  }
  const parsed = await jsonBody(c, WEBHOOK_MAX_BYTES);
  if (!parsed.ok && parsed.tooLarge) return tooLarge(c, WEBHOOK_MAX_BYTES);
  const body = parsed.ok ? parsed.value : null;
  if (!Array.isArray(body))
    return errorResponse(c, "bad_request", "Expected an array of transactions");
  const ours = body.filter((t): t is RawTx => isRawTx(t) && touchesProgram(t, c.env.PROGRAM_ID));
  const known = new Set<string>();
  for (const part of chunks(ours.map((t) => t.transaction.signatures[0] as string))) {
    const rows = await c.env.DB.prepare(
      `SELECT signature FROM indexed_txs WHERE signature IN (${part.map(() => "?").join(",")})`,
    )
      .bind(...part)
      .all<{ signature: string }>();
    for (const r of rows.results) known.add(r.signature);
  }
  const fresh = ours.filter((t) => !known.has(t.transaction.signatures[0] as string));
  const now = fresh.slice(0, WEBHOOK_MAX_TXS);
  // A failure here returns 500, so Helius retries; the cron poll catches anything still missed.
  const res = await applyTransactions(
    c.env.DB,
    now.map((t) => decodeTransaction(t, c.env.PROGRAM_ID)),
    "webhook",
  );
  c.executionCtx.waitUntil(publish(c.env, res.newEvents));
  const remaining = fresh.length - now.length;
  log("info", "indexer.webhook", {
    received: body.length,
    applied: res.applied,
    remaining,
    events: res.newEvents.length,
  });
  const out = {
    received: body.length,
    applied: res.applied,
    skipped: known.size + res.skipped,
    remaining,
  };
  return c.json(out, remaining ? 503 : 200);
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

// POST /internal/indexer/ingest { txs: RawTx[], failed?: [{ signature, slot, blockTime }] } —
// apply transactions fetched elsewhere (scripts/reindex.mjs), and record transactions that
// failed on chain (ok = 0, nothing else changes), like the cron and the webhook do.
// Recorded as backfill: nothing is published. At most 2 MB, 100 txs and 1000 failed.
admin.post("/ingest", async (c) => {
  const parsed = await jsonBody(c, ADMIN_MAX_BYTES);
  if (!parsed.ok && parsed.tooLarge) return tooLarge(c, ADMIN_MAX_BYTES);
  const body = (parsed.ok ? parsed.value : null) as { txs?: unknown[]; failed?: unknown[] } | null;
  const failed = body?.failed ?? [];
  if (
    !Array.isArray(body?.txs) ||
    body.txs.length > 100 ||
    !Array.isArray(failed) ||
    failed.length > 1000
  ) {
    return errorResponse(c, "bad_request", "Expected { txs: [...] } with at most 100 items");
  }
  const failedOk = failed.filter(
    (f): f is { signature: string; slot: number; blockTime?: number | null } =>
      typeof (f as { signature?: unknown })?.signature === "string" &&
      SIGNATURE.test((f as { signature: string }).signature) &&
      Number.isInteger((f as { slot?: unknown }).slot),
  );
  for (const part of chunks(failedOk, 50)) {
    await c.env.DB.batch(
      part.map((f) =>
        c.env.DB.prepare(
          `INSERT INTO indexed_txs (signature, slot, block_time, ok, source)
           VALUES (?, ?, ?, 0, 'backfill') ON CONFLICT(signature) DO NOTHING`,
        ).bind(f.signature, f.slot, f.blockTime ?? null),
      ),
    );
  }
  const txs = body.txs.filter(isRawTx).map((t) => decodeTransaction(t, c.env.PROGRAM_ID));
  const res = await applyTransactions(c.env.DB, txs, "backfill");
  return c.json({
    applied: res.applied,
    skipped: res.skipped,
    failed: failedOk.length,
    invalid: body.txs.length - txs.length + failed.length - failedOk.length,
  });
});

// POST /internal/indexer/cursor { head, backfillDone? } — where the cron's forward poll resumes.
// `head` must be a transaction the indexer already holds. The backfill only counts as done
// when the caller says so (`backfillDone: true`, after a full rebuild); otherwise the cron
// keeps walking back from `head`.
admin.post("/cursor", async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    head?: string;
    backfillDone?: boolean;
  } | null;
  if (!body?.head || !SIGNATURE.test(body.head)) {
    return errorResponse(c, "bad_request", "Expected { head: <signature> }");
  }
  const held = await c.env.DB.prepare("SELECT 1 AS ok FROM indexed_txs WHERE signature = ?")
    .bind(body.head)
    .first("ok");
  if (!held) return errorResponse(c, "bad_request", "head is not an indexed transaction");
  const now = Math.floor(Date.now() / 1000);
  const put = (name: string, value: string) =>
    c.env.DB.prepare(
      `INSERT INTO indexer_cursor (name, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).bind(name, value, now);
  await c.env.DB.batch([
    put("head", body.head),
    put("backfill_before", body.head),
    put("backfill_done", body.backfillDone === true ? "1" : "0"),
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

// POST /internal/indexer/verify { accounts: { <address>: <base64 data> | null }, slot? } —
// compare the given rounds and pools with account data read elsewhere (Node), and repair
// chain-owned fields. `slot`: the lowest context slot of the reads; without it, pool carry
// and missing closed_slot are reported but not repaired. At most 2 MB: send big sets in
// chunks (scripts/reindex.mjs sends 300 at a time).
admin.post("/verify", async (c) => {
  const parsed = await jsonBody(c, ADMIN_MAX_BYTES);
  if (!parsed.ok && parsed.tooLarge) return tooLarge(c, ADMIN_MAX_BYTES);
  const body = (parsed.ok ? parsed.value : null) as {
    accounts?: Record<string, string | null>;
    slot?: unknown;
  } | null;
  if (!body?.accounts || typeof body.accounts !== "object") {
    return errorResponse(c, "bad_request", "Expected { accounts: { address: base64 } }");
  }
  const accounts = body.accounts;
  const slot =
    Number.isSafeInteger(body.slot) && (body.slot as number) > 0 ? (body.slot as number) : null;
  return c.json(
    await reconcile(c.env.DB, accountsRpc(accounts, slot), { addresses: Object.keys(accounts) }),
  );
});

// POST /internal/indexer/step { maxTx?, backfill? } and /reconcile — the cron's work, on demand.
// Both need the RPC_URL secret (Helius); public devnet refuses requests from Workers.
admin.post("/step", async (c) => {
  if (!c.env.RPC_URL) return errorResponse(c, "upstream_unavailable", "RPC_URL is not set");
  const body = (await c.req.json().catch(() => ({}))) as { maxTx?: number; backfill?: boolean };
  const maxTx = Math.min(Math.max(Number(body.maxTx) || 10, 1), 20);
  let step: Awaited<ReturnType<typeof syncStep>>;
  try {
    step = await syncStep(
      { db: c.env.DB, rpc: httpRpc(c.env.RPC_URL), programId: c.env.PROGRAM_ID },
      { maxTx, backfill: body.backfill !== false },
    );
  } catch (err) {
    if (err instanceof RpcError) return errorResponse(c, "upstream_unavailable", err.message);
    throw err;
  }
  c.executionCtx.waitUntil(publish(c.env, step.newEvents));
  return c.json({ ...step, newEvents: step.newEvents.length });
});

admin.post("/reconcile", async (c) => {
  if (!c.env.RPC_URL) return errorResponse(c, "upstream_unavailable", "RPC_URL is not set");
  try {
    return c.json(await reconcile(c.env.DB, httpRpc(c.env.RPC_URL)));
  } catch (err) {
    if (err instanceof RpcError) return errorResponse(c, "upstream_unavailable", err.message);
    throw err;
  }
});

chainRoutes.route("/internal/indexer", admin);
