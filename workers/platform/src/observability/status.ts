// Pure health rules: raw numbers in, component states out. No I/O here, so every threshold is
// covered by a plain unit test (test/observability-status.test.ts) and the numbers live in one
// place. docs/ops/slos.md explains why each one is what it is.

export type Status = "ok" | "degraded" | "down" | "unknown";
export type ComponentId =
  | "database"
  | "cache"
  | "rpc"
  | "indexer"
  | "oracle"
  | "crank"
  | "realtime"
  | "queue"
  | "jobs"
  | "settlement";

export interface Component {
  id: ComponentId;
  status: Status;
  /** One short plain sentence for the status page. Never a secret, a host or a stack trace. */
  detail?: string;
  /** The number behind the status (seconds, ms or a count), when there is one. */
  value?: number;
}

export const THRESHOLDS = {
  /** Slow RPC answer. */
  rpcSlowMs: 3_000,
  /** Indexer lag: the SLO is p95 under 90 s; past 5 minutes players see stale vaults. */
  indexerLagDegraded: 90,
  indexerLagDown: 300,
  /** Pyth push feed: rounds void when the price is older than the pool's window. */
  oracleDegraded: 120,
  oracleDown: 600,
  /** The crank ticks about every minute. */
  crankDegraded: 180,
  crankDown: 600,
  /** A round with tickets that is still open this long after its end breaks the settle SLO. */
  settleGraceSecs: 120,
  settleDown: 600,
  /** Failures in a row before a job counts as failing. */
  jobFailures: 3,
} as const;

/** The components whose failure means players cannot play (or cannot be paid). */
export const CRITICAL: readonly ComponentId[] = ["database", "rpc", "settlement"];

export const LABELS: Record<ComponentId, string> = {
  database: "Database",
  cache: "Cache",
  rpc: "Solana connection",
  indexer: "Vault indexer",
  oracle: "Price feeds",
  crank: "Round crank",
  realtime: "Live updates",
  queue: "Event queue",
  jobs: "Background jobs",
  settlement: "Round settlement",
};

/** The one plain sentence shown when a component is not ok (status page, banner). */
export const DETAILS: Record<ComponentId, string> = {
  database: "The database is not answering",
  cache: "The cache is not answering",
  rpc: "The Solana connection is slow or down",
  indexer: "New tickets are showing up late",
  oracle: "Prices are stale, so new rounds may be voided and refunded",
  crank: "Rounds may open and settle late",
  realtime: "Live updates are not answering",
  queue: "Some events were not delivered",
  jobs: "A background job keeps failing",
  settlement: "Some rounds are waiting to be settled",
};

export const COMPONENT_IDS = Object.keys(LABELS) as ComponentId[];
const CODES: Status[] = ["ok", "degraded", "down", "unknown"];

/** Rebuild the public view of a component from the code stored in a sample (0 ok .. 3 unknown). */
export function fromCode(id: ComponentId, code: number | undefined): Component {
  const status = CODES[code ?? 3] ?? "unknown";
  return {
    id,
    status,
    ...(status === "degraded" || status === "down" ? { detail: DETAILS[id] } : {}),
  };
}

const rank: Record<Status, number> = { unknown: 0, ok: 0, degraded: 1, down: 2 };

export function worst(statuses: Status[]): Status {
  let out: Status = "ok";
  for (const s of statuses) if (rank[s] > rank[out]) out = s;
  return out;
}

/** Overall state: any critical component down is "down"; anything else wrong is "degraded". */
export function overall(components: Component[]): Status {
  if (components.some((c) => CRITICAL.includes(c.id) && c.status === "down")) return "down";
  const w = worst(components.map((c) => c.status));
  return w === "down" ? "degraded" : w;
}

export const stateCode = (s: Status): 0 | 1 | 2 => (s === "down" ? 2 : s === "degraded" ? 1 : 0);
export const stateName = (n: number): Status => (n >= 2 ? "down" : n === 1 ? "degraded" : "ok");

/** Age in seconds → status with two thresholds. `null` (no reading) is unknown, not ok. */
export function byAge(age: number | null, degraded: number, down: number): Status {
  if (age === null) return "unknown";
  return age >= down ? "down" : age >= degraded ? "degraded" : "ok";
}

export function rpcStatus(ms: number | null, failed: boolean): Component {
  if (failed)
    return { id: "rpc", status: "down", detail: "The Solana connection is not answering" };
  if (ms === null) return { id: "rpc", status: "unknown" };
  const slow = ms >= THRESHOLDS.rpcSlowMs;
  return {
    id: "rpc",
    status: slow ? "degraded" : "ok",
    value: ms,
    ...(slow ? { detail: "The Solana connection is slow" } : {}),
  };
}

export function indexerStatus(lag: number | null): Component {
  const status = byAge(lag, THRESHOLDS.indexerLagDegraded, THRESHOLDS.indexerLagDown);
  return {
    id: "indexer",
    status,
    ...(lag === null ? {} : { value: lag }),
    ...(status === "degraded" || status === "down"
      ? { detail: "New tickets are showing up late" }
      : {}),
  };
}

export function oracleStatus(age: number | null, missing = false): Component {
  if (missing) return { id: "oracle", status: "down", detail: "No price from the feeds" };
  const status = byAge(age, THRESHOLDS.oracleDegraded, THRESHOLDS.oracleDown);
  return {
    id: "oracle",
    status,
    ...(age === null ? {} : { value: age }),
    ...(status === "degraded" || status === "down"
      ? { detail: "Prices are stale, so new rounds may be voided and refunded" }
      : {}),
  };
}

export function crankStatus(age: number | null): Component {
  const status = byAge(age, THRESHOLDS.crankDegraded, THRESHOLDS.crankDown);
  return {
    id: "crank",
    status,
    ...(age === null ? {} : { value: age }),
    ...(status === "degraded" || status === "down"
      ? { detail: "Rounds may open and settle late" }
      : {}),
  };
}

export function settlementStatus(overdue: number, oldestOverdueSecs: number | null): Component {
  if (overdue <= 0) return { id: "settlement", status: "ok", value: 0 };
  const down = (oldestOverdueSecs ?? 0) >= THRESHOLDS.settleDown;
  return {
    id: "settlement",
    status: down ? "down" : "degraded",
    value: overdue,
    detail: "Some rounds are waiting to be settled",
  };
}

export function queueStatus(unresolved: number): Component {
  return unresolved > 0
    ? {
        id: "queue",
        status: "degraded",
        value: unresolved,
        detail: "Some events were not delivered",
      }
    : { id: "queue", status: "ok", value: 0 };
}

export function jobsStatus(failing: number): Component {
  return failing > 0
    ? { id: "jobs", status: "degraded", value: failing, detail: "A background job keeps failing" }
    : { id: "jobs", status: "ok", value: 0 };
}

// ---------------------------------------------------------------------------------------------
// Error budget (docs/ops/slos.md): availability 99.5% a month = 0.5% of minutes may be "down".

export const AVAILABILITY_TARGET = 0.995;
export const ERROR_BUDGET = 1 - AVAILABILITY_TARGET;

/** How many times faster than "exactly on budget" the bad minutes are burning. */
export function burnRate(bad: number, total: number): number {
  return total > 0 ? bad / total / ERROR_BUDGET : 0;
}

export type Burn = "ok" | "slow" | "fast";

/**
 * Two windows, each needing the short and the long one to agree (Google SRE workbook): a fast
 * burn (14.4x over 1 hour would spend 2% of the month's budget) and a slow one (6x over 6 hours).
 * The fast rule is 1 hour against the last 5 minutes; the slow rule 6 hours against 30 minutes.
 */
export function burnState(w: {
  m5: [number, number];
  h1: [number, number];
  m30: [number, number];
  h6: [number, number];
}): Burn {
  const r = (x: [number, number]) => burnRate(x[0], x[1]);
  if (r(w.h1) >= 14.4 && r(w.m5) >= 14.4) return "fast";
  if (r(w.h6) >= 6 && r(w.m30) >= 6) return "slow";
  return "ok";
}

/** Samples that count as one bad minute: the state is "down". */
export const BAD_STATE = 2;
