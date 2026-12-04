// Board periods (UTC). A period key names one board: day:2026-12-04, week:2026-11-30 (the
// Monday), month:2026-12, all. A vault counts in the period holding its settle time.
import { dayKey, weekKey } from "@safecrack/shared/stats";

export const PERIOD_KINDS = ["day", "week", "month", "all"] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];

/** API names for "the current one". */
export const PERIOD_ALIASES: Record<string, PeriodKind> = {
  daily: "day",
  weekly: "week",
  monthly: "month",
  "all-time": "all",
  all: "all",
};

export interface Period {
  kind: PeriodKind;
  key: string;
  /** Inclusive start and exclusive end, unix seconds. `all` spans everything. */
  start: number;
  end: number;
}

const DAY = 86_400;
const ALL_END = 32_503_680_000; // year 3000

const utc = (y: number, m: number, d = 1) => Date.UTC(y, m, d) / 1000;

/** The period of `kind` that holds `unixSec`. */
export function periodAt(kind: PeriodKind, unixSec: number): Period {
  if (kind === "all") return { kind, key: "all", start: 0, end: ALL_END };
  if (kind === "day") {
    const start = Math.floor(unixSec / DAY) * DAY;
    return { kind, key: `day:${dayKey(start)}`, start, end: start + DAY };
  }
  if (kind === "week") {
    const monday = weekKey(unixSec);
    const start = Date.parse(`${monday}T00:00:00Z`) / 1000;
    return { kind, key: `week:${monday}`, start, end: start + 7 * DAY };
  }
  const d = new Date(unixSec * 1000);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  return {
    kind,
    key: `month:${y}-${String(m + 1).padStart(2, "0")}`,
    start: utc(y, m),
    end: utc(y, m + 1),
  };
}

/** Parse a period key (or an alias like `weekly`, resolved at `now`). Null when malformed. */
export function parsePeriod(raw: string, now: number): Period | null {
  const alias = PERIOD_ALIASES[raw];
  if (alias) return periodAt(alias, now);
  let m = /^day:(\d{4}-\d{2}-\d{2})$/.exec(raw);
  if (m) {
    const t = Date.parse(`${m[1]}T00:00:00Z`);
    if (Number.isNaN(t)) return null;
    const p = periodAt("day", t / 1000);
    return p.key === raw ? p : null;
  }
  m = /^week:(\d{4}-\d{2}-\d{2})$/.exec(raw);
  if (m) {
    const t = Date.parse(`${m[1]}T00:00:00Z`);
    if (Number.isNaN(t)) return null;
    const p = periodAt("week", t / 1000);
    return p.key === raw ? p : null; // must be a Monday
  }
  m = /^month:(\d{4})-(\d{2})$/.exec(raw);
  if (m) {
    const month = Number(m[2]);
    if (month < 1 || month > 12) return null;
    return periodAt("month", utc(Number(m[1]), month - 1));
  }
  return null;
}

/** The period just before `p` (for "improved most"); null for all-time. */
export function previousPeriod(p: Period): Period | null {
  return p.kind === "all" ? null : periodAt(p.kind, p.start - 1);
}

/** Every board a vault settled at `unixSec` touches. */
export const periodsAt = (unixSec: number): Period[] =>
  PERIOD_KINDS.map((k) => periodAt(k, unixSec));

/** Boards before this make no sense (the game started later); reads for them are refused. */
export const EARLIEST = Date.UTC(2025, 0, 1) / 1000;

/** UTC day string `YYYY-MM-DD` of a unix time. */
export const dayOf = (unixSec: number) => dayKey(unixSec);

/** The `[from, to)` day strings of a period, for board_daily (`all` spans every day). */
export function dayRange(p: Period): { from: string; to: string } {
  if (p.kind === "all") return { from: "0000-00-00", to: "9999-99-99" };
  return { from: dayKey(p.start), to: dayKey(p.end) };
}
