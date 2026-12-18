// Owned by workstream: public-api. GET /api/v1/public/vaults, /vaults/:roundId, /result, /crowd.
// Reads the insights readers (round_crowd, roundDetail); answers sk_test_ keys from fixtures.
import {
  pageOf,
  zPageQuery,
  zVault,
  zVaultCrowd,
  zVaultDetail,
  zVaultResult,
} from "@safecrack/shared/public-api";
import {
  SANDBOX_UPCOMING,
  SANDBOX_VAULTS,
  sandboxCrowd,
  sandboxResult,
  toListItem,
} from "@safecrack/shared/public-fixtures";
import { Hono } from "hono";
import { z } from "zod";
import { decodeKey, encodeKey, findRound, roundDetail, whereOf } from "../insights/history";
import { ApiException } from "../lib/errors";
import { queryParams, zAddress } from "../lib/validate";
import { publicRoute } from "./auth";
import { describePublic } from "./describe";
import { sendJson } from "./respond";
import {
  crowdOf,
  detailOf,
  type PoolInfo,
  resultOf,
  upcomingOf,
  type VaultRow,
  vaultOf,
} from "./serialize";
import type { PublicBindings } from "./types";

export const vaults = new Hono<PublicBindings>();

const ROUTE = { scope: "vaults:read", group: "vaults", anonymous: true } as const;

// ---------------------------------------------------------------------------------------------
// Readers

const POOLS_TTL_MS = 5 * 60_000;
let poolCache: { at: number; rows: Map<string, PoolInfo> } | null = null;
/** Tests reset the pools table between cases. */
export const resetPublicReaders = () => {
  poolCache = null;
};

/** Pools change only when one is created, so keep them per isolate for a few minutes. */
async function poolsOf(db: D1Database): Promise<Map<string, PoolInfo>> {
  if (poolCache && Date.now() - poolCache.at < POOLS_TTL_MS) return poolCache.rows;
  const rows = (
    await db.prepare("SELECT address, kind, legs, stake, round_secs FROM pools").all<PoolInfo>()
  ).results;
  poolCache = { at: Date.now(), rows: new Map(rows.map((p) => [p.address, p])) };
  return poolCache.rows;
}

const STATE_OF = { active: 0, settled: 1, void: 2 } as const;

const ListQuery = zPageQuery.extend({
  status: z
    .enum(["upcoming", "active", "settled", "void"])
    .optional()
    .meta({ description: "Only vaults in this state. Leave out for everything, newest first." }),
  pool: zAddress.optional().meta({ description: "Only this pool." }),
  mode: z.string().max(40).optional().meta({ description: "Only this vault mode, e.g. classic." }),
});

async function listVaults(db: D1Database, q: z.infer<typeof ListQuery>, now: number) {
  const pools = await poolsOf(db);
  if (q.status === "upcoming") {
    // A schedule, not rows: the next slot of each pool that has run lately.
    const since = now - 2 * 86_400;
    const last = (
      await db
        .prepare(
          `SELECT pool, mode, MAX(lock_ts) AS lock_ts FROM round_crowd
           WHERE lock_ts > ? ${q.pool ? "AND pool = ?" : ""} GROUP BY pool`,
        )
        .bind(...(q.pool ? [since, q.pool] : [since]))
        .all<{ pool: string; mode: string; lock_ts: number }>()
    ).results;
    const items = last
      .flatMap((l) => {
        const pool = pools.get(l.pool);
        if (!pool || (q.mode && l.mode !== q.mode)) return [];
        const secs = pool.round_secs;
        // The slot after the latest round; if the crank fell behind, the next one still ahead.
        const k = l.lock_ts > now ? 1 : Math.floor((now - l.lock_ts) / secs) + 1;
        return [upcomingOf(pool, l.mode, l.lock_ts + k * secs, secs)];
      })
      .sort((a, b) => (a.lockTs ?? 0) - (b.lockTs ?? 0) || a.pool.localeCompare(b.pool))
      .slice(0, q.limit);
    return { data: items, next: null };
  }
  const cursor = decodeKey(q.cursor);
  if (cursor === null) throw new ApiException("bad_request", "Invalid cursor");
  const w = await whereOf(db, {
    state: q.status ? STATE_OF[q.status] : undefined,
    mode: q.mode,
  });
  const where = [w.sql];
  const params: (string | number)[] = [...w.params];
  if (q.pool) {
    where.push("c.pool = ?");
    params.push(q.pool);
  }
  if (cursor) {
    where.push("(c.lock_ts < ? OR (c.lock_ts = ? AND c.round < ?))");
    params.push(cursor[0], cursor[0], cursor[1]);
  }
  // Keyset paging on (lock_ts, round): a vault inserted while you page never shifts the next page.
  const rows = (
    await db
      .prepare(
        `SELECT c.round, c.pool, c.round_id, c.mode, c.state, c.lock_ts, r.end_ts, c.tickets
         FROM round_crowd c LEFT JOIN rounds r ON r.address = c.round
         WHERE ${where.join(" AND ")} ORDER BY c.lock_ts DESC, c.round DESC LIMIT ?`,
      )
      .bind(...params, q.limit + 1)
      .all<VaultRow>()
  ).results;
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return {
    data: page.map((r) => vaultOf(r, pools.get(r.pool))),
    next: rows.length > q.limit && last ? encodeKey([last.lock_ts as number, last.round]) : null,
  };
}

const IdQuery = z.object({
  pool: zAddress.optional().meta({
    description: "Needed only when a numeric round id exists in more than one pool.",
  }),
});

/** Same check for real and sandbox keys, so a test key sees the errors a live key will. */
function assertVaultId(id: string): void {
  if (!/^\d{1,19}$/.test(id) && !zAddress.safeParse(id).success) {
    throw new ApiException("bad_request", "Use a round address or a numeric round id");
  }
}

/** The round, as roundDetail reads it, with no wallet: nothing per-player comes back. */
async function loadVault(db: D1Database, id: string, pool: string | undefined) {
  assertVaultId(id);
  const r = await findRound(db, id, pool);
  if (r === "conflict") throw new ApiException("conflict", "Several pools have this round id");
  if (!r) throw new ApiException("not_found", "Vault not found");
  const [detail, pools, mode] = await Promise.all([
    roundDetail(db, r),
    poolsOf(db),
    db
      .prepare("SELECT mode FROM round_crowd WHERE round = ?")
      .bind(r.address)
      .first<{ mode: string }>(),
  ]);
  return { detail, pool: pools.get(r.pool), mode: mode?.mode ?? "classic" };
}

const freshnessOf = (status: string) => (status === "active" ? "live" : "final");

function sandboxFind(id: string, pool: string | undefined) {
  assertVaultId(id);
  const v = SANDBOX_VAULTS.find((s) => s.address === id || s.roundId === id);
  if (!v || (pool && v.pool !== pool)) throw new ApiException("not_found", "Vault not found");
  return v;
}

// ---------------------------------------------------------------------------------------------
// Routes

const exampleVault = SANDBOX_VAULTS[1] as (typeof SANDBOX_VAULTS)[number];
const exampleListItem = toListItem(exampleVault);

describePublic({
  path: "/vaults",
  summary: "List vaults, newest first",
  description:
    "One vault is one round of a pool: five calls, a lock time and a result. `status=upcoming` lists the next scheduled slot of each pool (no round account exists yet). Page with `next`.",
  ...ROUTE,
  query: ListQuery,
  response: pageOf(zVault),
  example: { data: [exampleListItem, SANDBOX_UPCOMING], next: null },
});
vaults.get("/public/vaults", publicRoute(ROUTE), queryParams(ListQuery), async (c) => {
  const q = c.req.valid("query");
  const live = q.status === "upcoming" || q.status === "active" || !q.status;
  if (c.get("sandbox")) {
    const pool =
      q.status === "upcoming"
        ? [SANDBOX_UPCOMING]
        : SANDBOX_VAULTS.filter((v) => !q.status || v.status === q.status).map(toListItem);
    const all = pool.map((v) => zVault.parse(v));
    const from = q.cursor ? Number(q.cursor) : 0;
    if (!Number.isInteger(from) || from < 0)
      throw new ApiException("bad_request", "Invalid cursor");
    const page = all.slice(from, from + q.limit);
    const next = from + q.limit < all.length ? String(from + q.limit) : null;
    return sendJson(c, { data: page, next }, "warm");
  }
  const body = await listVaults(c.env.DB, q, Math.floor(Date.now() / 1000));
  return sendJson(c, body, live ? "live" : "warm");
});

describePublic({
  path: "/vaults/:roundId",
  summary: "One vault: questions, price path and outcome",
  description: "`roundId` is the round account address or its numeric id.",
  ...ROUTE,
  query: IdQuery,
  response: zVaultDetail,
  example: exampleVault,
});
vaults.get("/public/vaults/:roundId", publicRoute(ROUTE), queryParams(IdQuery), async (c) => {
  const { pool } = c.req.valid("query");
  const id = c.req.param("roundId");
  if (c.get("sandbox")) return sendJson(c, sandboxFind(id, pool), "warm");
  const v = await loadVault(c.env.DB, id, pool);
  const body = detailOf(v.detail, v.mode, v.pool);
  return sendJson(c, body, freshnessOf(body.status));
});

describePublic({
  path: "/vaults/:roundId/result",
  summary: "The answer to each of the five calls, the pot and the winners",
  ...ROUTE,
  query: IdQuery,
  response: zVaultResult,
  example: sandboxResult(exampleVault),
});
vaults.get(
  "/public/vaults/:roundId/result",
  publicRoute(ROUTE),
  queryParams(IdQuery),
  async (c) => {
    const { pool } = c.req.valid("query");
    const id = c.req.param("roundId");
    if (c.get("sandbox")) return sendJson(c, sandboxResult(sandboxFind(id, pool)), "warm");
    const body = resultOf((await loadVault(c.env.DB, id, pool)).detail);
    return sendJson(c, body, freshnessOf(body.status));
  },
);

describePublic({
  path: "/vaults/:roundId/crowd",
  summary: "How the crowd called it: yes and no per call, the majority and the curve to lock",
  description: "Counts only. No ticket is tied to a player here.",
  ...ROUTE,
  query: IdQuery,
  response: zVaultCrowd,
  example: sandboxCrowd(exampleVault),
});
vaults.get("/public/vaults/:roundId/crowd", publicRoute(ROUTE), queryParams(IdQuery), async (c) => {
  const { pool } = c.req.valid("query");
  const id = c.req.param("roundId");
  if (c.get("sandbox")) return sendJson(c, sandboxCrowd(sandboxFind(id, pool)), "warm");
  const body = crowdOf((await loadVault(c.env.DB, id, pool)).detail);
  return sendJson(c, body, freshnessOf(body.status));
});
