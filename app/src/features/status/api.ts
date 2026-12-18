// The status API (workers/platform/src/routes/health.ts, GET /api/v1/status). Public, cached 30 s
// by the Worker, answers 404 while the Worker's FEATURE_STATUS is not "on".
import { API, errorText } from "../../lib/api";
import { accountBase } from "../../lib/auth";

export type Health = "ok" | "degraded" | "down" | "unknown";

export interface StatusComponent {
  id: string;
  label: string;
  status: Health;
  detail?: string;
}

export interface StatusBody {
  status: Health;
  /** Unix seconds of the last sample, or null before the first one. */
  updatedAt: number | null;
  /** The sampler itself stopped: the numbers are old. */
  stale: boolean;
  components: StatusComponent[];
  /** One cell per ten minutes. state: 0 ok, 1 degraded, 2 down, 3 unknown. */
  strip: { ts: number; state: number }[];
  slo: {
    availabilityTarget: number;
    availability30d: number | null;
    budgetUsedPct: number | null;
    roundsOnTime30d: { pct: number | null; total: number };
    indexerLagP95: number | null;
  };
  load: "normal" | "busy" | "limited";
  shed: string[];
}

/** An API failure that keeps the HTTP status, so 404 ("not switched on here") reads differently from "down". */
export class StatusError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Null when this build has no account server (the old round server, GitHub Pages). */
export const statusBase = () => accountBase(API);

export async function fetchStatus(): Promise<StatusBody> {
  const base = statusBase();
  if (!base) throw new StatusError("Status needs the Safecrack server", 404);
  const r = await fetch(`${base}/status`).catch(() => {
    throw new StatusError("Can't reach the server", 0);
  });
  const j: unknown = await r.json().catch(() => ({}));
  if (!r.ok) throw new StatusError(errorText(j, r.status), r.status);
  return j as StatusBody;
}

export const HEALTH_LABEL: Record<Health, string> = {
  ok: "Working",
  degraded: "Slow",
  down: "Down",
  unknown: "Checking",
};

export const HEALTH_TONE = { ok: "hit", degraded: "signal", down: "danger", unknown: "neutral" } as const;

export const HEADLINE: Record<Health, string> = {
  ok: "Everything is working",
  degraded: "Some parts are slow",
  down: "Something is broken",
  unknown: "Checking the vault",
};

export const pctText = (n: number | null, digits = 2) => (n === null ? "No data yet" : `${n.toFixed(digits)}%`);
