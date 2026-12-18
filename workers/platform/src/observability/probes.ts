// The checks behind GET /api/v1/health/deep and the sampler's live tick. Each probe is one
// subrequest (D1 is one batch), and every one has a timeout, so a hung dependency shows up as
// "down" instead of hanging the health check. Probes are injected so tests can fail them one by
// one (test/observability-health.test.ts).
import { PYTH } from "../lib/game/deployment";
import { readPyth } from "../lib/game/reads";
import type { Env } from "../lib/env";
import { httpRpc } from "../indexer/rpc";
import { stateCode, type Component, type Status, THRESHOLDS } from "./status";
import {
  crankStatus,
  indexerStatus,
  jobsStatus,
  oracleStatus,
  queueStatus,
  rpcStatus,
  settlementStatus,
} from "./status";

export const PROBE_TIMEOUT_MS = 4_000;

export function withTimeout<T>(p: Promise<T>, ms = PROBE_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export interface RpcReading {
  ms: number;
  /** The newest transaction the program has on chain, and when. */
  newest: { signature: string; blockTime: number | null } | null;
}
export interface OracleReading {
  /** Seconds since the older of the two feeds published; null when no feed answered. */
  age: number | null;
  missing: boolean;
}

export interface Probes {
  kv(env: Env): Promise<void>;
  /** `fetcher`: the cron tick passes budget.fetch so these subrequests are counted. */
  rpc(env: Env, fetcher?: typeof fetch): Promise<RpcReading>;
  oracle(env: Env, now: number, fetcher?: typeof fetch): Promise<OracleReading>;
  /** Seconds since the crank's last tick, or null when CRANK_STATUS_URL is not set. */
  crank(env: Env, now: number, fetcher?: typeof fetch): Promise<number | null>;
  realtime(env: Env): Promise<void>;
}

const b64bytes = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/**
 * The crank's /status says when it last ticked. Accepts `lastTickAt` in seconds or milliseconds
 * (docs/ops/runbooks/crank-stalled.md pins the shape with crank-cloudflare).
 */
export function crankAge(body: unknown, now: number): number | null {
  const raw =
    (body as { lastTickAt?: unknown; lastTick?: unknown } | null)?.lastTickAt ??
    (body as { lastTick?: unknown } | null)?.lastTick;
  const n = typeof raw === "string" ? Date.parse(raw) / 1000 : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  const secs = n > 1e11 ? n / 1000 : n;
  return Math.max(0, Math.floor(now / 1000 - secs));
}

export const defaultProbes: Probes = {
  async kv(env) {
    await withTimeout(env.CACHE.get("health:probe"));
  },

  async rpc(env, fetcher) {
    if (!env.RPC_URL) throw new Error("RPC_URL not set");
    const rpc = httpRpc(env.RPC_URL, { minIntervalMs: 0, fetch: fetcher });
    const started = Date.now();
    const [newest] = await withTimeout(
      rpc.getSignatures(env.PROGRAM_ID, { limit: 1, commitment: "confirmed" }),
    );
    return {
      ms: Date.now() - started,
      newest: newest ? { signature: newest.signature, blockTime: newest.blockTime ?? null } : null,
    };
  },

  async oracle(env, now, fetcher) {
    if (!env.RPC_URL) throw new Error("RPC_URL not set");
    const rpc = httpRpc(env.RPC_URL, { minIntervalMs: 0, fetch: fetcher });
    const { values } = await withTimeout(rpc.getMultipleAccounts([PYTH.SOL, PYTH.BTC]));
    if (values.some((v) => v === null)) return { age: null, missing: true };
    const oldest = Math.min(...values.map((v) => readPyth(b64bytes(v as string)).publishTs));
    return { age: Math.max(0, Math.floor(now / 1000) - oldest), missing: false };
  },

  async crank(env, now, fetcher = fetch) {
    const url = env.CRANK_STATUS_URL;
    if (!url?.startsWith("https://")) return null;
    const res = await withTimeout(fetcher(url, { headers: { accept: "application/json" } }));
    if (!res.ok) throw new Error(`crank status ${res.status}`);
    return crankAge(await res.json().catch(() => null), now);
  },

  async realtime(env) {
    const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName("health"));
    await withTimeout(stub.ping());
  },
};

// ---------------------------------------------------------------------------------------------
// The D1 half: one batch, shared by the deep check and the sampler.

export interface DbReading {
  overdueRounds: number;
  oldestOverdueSecs: number | null;
  deadLetters: number;
  failingJobs: number;
  /** Whether the newest chain transaction is in indexed_txs; null when there was none to look up. */
  newestIndexed: boolean | null;
}

/** The statements, in a fixed order that `parseDb` reads back. */
export function dbStatements(env: Env, nowSecs: number, newestSignature: string | null) {
  const db = env.DB;
  return [
    db
      .prepare(
        `SELECT COUNT(*) AS n, MIN(end_ts) AS oldest FROM rounds
         WHERE state = 0 AND tickets > 0 AND end_ts < ?1 AND end_ts > ?2`,
      )
      .bind(nowSecs - THRESHOLDS.settleGraceSecs, nowSecs - 86_400),
    db.prepare("SELECT COUNT(*) AS n FROM dead_letters WHERE resolved_at IS NULL"),
    db
      .prepare("SELECT COUNT(*) AS n FROM job_runs WHERE consecutive_failures >= ?1")
      .bind(THRESHOLDS.jobFailures),
    newestSignature
      ? db.prepare("SELECT 1 AS hit FROM indexed_txs WHERE signature = ?1").bind(newestSignature)
      : db.prepare("SELECT 0 AS hit WHERE 0"),
  ];
}
export const DB_STATEMENTS = 4;

export function parseDb(
  results: { results: Record<string, unknown>[] }[],
  nowSecs: number,
  hadSignature: boolean,
): DbReading {
  const overdue = results[0]?.results[0] as { n?: number; oldest?: number | null } | undefined;
  return {
    overdueRounds: Number(overdue?.n ?? 0),
    oldestOverdueSecs: overdue?.oldest ? nowSecs - Number(overdue.oldest) : null,
    deadLetters: Number((results[1]?.results[0] as { n?: number } | undefined)?.n ?? 0),
    failingJobs: Number((results[2]?.results[0] as { n?: number } | undefined)?.n ?? 0),
    newestIndexed: hadSignature ? (results[3]?.results.length ?? 0) > 0 : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Everything together

export interface Reading {
  /** Whether the live probes ran (false on quiet minutes: only the D1 numbers are fresh). */
  live: boolean;
  rpc: { ms: number | null; failed: boolean };
  indexerLag: number | null;
  oracle: OracleReading & { failed: boolean };
  crankAge: number | null;
  crankFailed: boolean;
  kvOk: boolean;
  realtimeOk: boolean;
  /** null when D1 did not answer. */
  db: DbReading | null;
}

const settle = async <T>(p: Promise<T>): Promise<{ ok: true; v: T } | { ok: false }> =>
  p.then(
    (v) => ({ ok: true as const, v }),
    () => ({ ok: false as const }),
  );

export interface TakeOptions {
  probes?: Probes;
  now?: number;
  /** false: skip the live probes and read only D1 (the sampler's quiet minutes). */
  live?: boolean;
  /** More statements for the same D1 batch (the sampler reads its own tables with them). */
  extra?: D1PreparedStatement[];
  /** The cron budget's fetch: every probe subrequest goes through it so it is counted. */
  fetcher?: typeof fetch;
}

/**
 * Run every probe at once, then the D1 batch (it needs the newest chain signature). At most six
 * subrequests: KV, RPC signatures, RPC accounts, crank, Durable Object, D1.
 */
export async function takeReading(
  env: Env,
  opts: TakeOptions = {},
): Promise<{ reading: Reading; extra: { results: Record<string, unknown>[] }[] }> {
  const probes = opts.probes ?? defaultProbes;
  const now = opts.now ?? Date.now();
  const live = opts.live ?? true;
  const never = Promise.resolve({ ok: false as const });
  const [kv, rpc, oracle, crank, realtime] = live
    ? await Promise.all([
        settle(probes.kv(env)),
        settle(probes.rpc(env, opts.fetcher)),
        settle(probes.oracle(env, now, opts.fetcher)),
        settle(probes.crank(env, now, opts.fetcher)),
        settle(probes.realtime(env)),
      ])
    : await Promise.all([never, never, never, never, never]);
  const newest = rpc.ok ? rpc.v.newest : null;
  const nowSecs = Math.floor(now / 1000);
  let db: DbReading | null = null;
  let extra: { results: Record<string, unknown>[] }[] = [];
  try {
    const out = await withTimeout(
      env.DB.batch([
        ...dbStatements(env, nowSecs, newest?.signature ?? null),
        ...(opts.extra ?? []),
      ]),
    );
    db = parseDb(out as never, nowSecs, !!newest);
    extra = out.slice(DB_STATEMENTS) as never;
  } catch {
    db = null;
  }

  // Lag: zero when the newest transaction is already indexed, else how old that transaction is.
  let indexerLag: number | null = null;
  if (rpc.ok && db) {
    if (!newest || db.newestIndexed) indexerLag = 0;
    else if (newest.blockTime) indexerLag = Math.max(0, nowSecs - newest.blockTime);
  }
  const reading: Reading = {
    live,
    rpc: { ms: rpc.ok ? rpc.v.ms : null, failed: live && !rpc.ok },
    indexerLag,
    oracle: oracle.ok
      ? { ...oracle.v, failed: false }
      : { age: null, missing: false, failed: live },
    crankAge: crank.ok ? crank.v : null,
    crankFailed: live && !crank.ok,
    kvOk: !live || kv.ok,
    realtimeOk: !live || realtime.ok,
    db,
  };
  return { reading, extra };
}

/** Turn raw readings into the components the status page shows. */
export function components(r: Reading, crankConfigured: boolean): Component[] {
  const out: Component[] = [];
  out.push(
    r.db
      ? { id: "database", status: "ok" }
      : { id: "database", status: "down", detail: "The database is not answering" },
  );
  out.push(
    r.kvOk
      ? { id: "cache", status: "ok" }
      : { id: "cache", status: "degraded", detail: "The cache is not answering" },
  );
  out.push(rpcStatus(r.rpc.ms, r.rpc.failed));
  out.push(r.rpc.failed ? { id: "indexer", status: "unknown" } : indexerStatus(r.indexerLag));
  out.push(
    r.oracle.failed
      ? { id: "oracle", status: "unknown" }
      : oracleStatus(r.oracle.age, r.oracle.missing),
  );
  out.push(
    !crankConfigured
      ? { id: "crank", status: "unknown" }
      : r.crankFailed
        ? { id: "crank", status: "down", detail: "The crank status page is not answering" }
        : crankStatus(r.crankAge),
  );
  out.push(
    r.realtimeOk
      ? { id: "realtime", status: "ok" }
      : { id: "realtime", status: "degraded", detail: "Live updates are not answering" },
  );
  out.push(r.db ? queueStatus(r.db.deadLetters) : { id: "queue", status: "unknown" });
  out.push(r.db ? jobsStatus(r.db.failingJobs) : { id: "jobs", status: "unknown" });
  out.push(
    r.db
      ? settlementStatus(r.db.overdueRounds, r.db.oldestOverdueSecs)
      : { id: "settlement", status: "unknown" },
  );
  return out;
}

export type { Status };
export { stateCode };
