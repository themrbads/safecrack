/**
 * Vault modes (roadmap 3.1). Owned by workstream: vault-modes.
 *
 * A mode is a kind of vault: its own pool on chain plus a registry row (`vault_modes` in D1)
 * with title, theme, schedule and tags. A pool with no row is `classic`. The program decides
 * payouts per pool; nothing here changes who gets paid.
 *
 * Other workstreams group by mode through `modeForPool()` only, so the pool -> mode join stays
 * in one place.
 */
import { z } from "zod";

export const MODE_IDS = [
  "classic",
  "sol_only",
  "btc_only",
  "multi_asset",
  "high_difficulty",
  "beginner",
  "weekend_mega",
  "event",
  "themed",
  "limited_time",
  "community",
  "sponsored",
  "tournament",
] as const;
export type ModeId = (typeof MODE_IDS)[number];
export const DEFAULT_MODE: ModeId = "classic";

export const MODE_STATUSES = ["draft", "live", "ended"] as const;
export type ModeStatus = (typeof MODE_STATUSES)[number];

/** Short copy per mode: a card title and one line on what makes it different. */
export const MODE_INFO: Record<ModeId, { title: string; blurb: string }> = {
  classic: { title: "Classic vault", blurb: "Five calls on SOL and BTC every 15 minutes." },
  sol_only: { title: "SOL vault", blurb: "Every call is on SOL." },
  btc_only: { title: "BTC vault", blurb: "Every call is on BTC." },
  multi_asset: { title: "Cross vault", blurb: "Calls that pit SOL against BTC." },
  high_difficulty: {
    title: "Hard vault",
    blurb: "Bigger moves to call. Fewer perfect tickets, bigger pot.",
  },
  beginner: { title: "Starter vault", blurb: "Three calls instead of five, with hints." },
  weekend_mega: {
    title: "Weekend mega vault",
    blurb: "Friday night to Sunday, longer rounds, a seeded pot.",
  },
  event: { title: "Event vault", blurb: "Open for one event only." },
  themed: { title: "Themed vault", blurb: "Same calls, its own look." },
  limited_time: { title: "Limited vault", blurb: "Open for a short window, then it closes." },
  community: { title: "Community vault", blurb: "Run by a community." },
  sponsored: { title: "Sponsored vault", blurb: "A sponsor added to the pot." },
  tournament: { title: "Tournament vault", blurb: "Rounds that count for a tournament." },
};

export const modeIdSchema = z.enum(MODE_IDS);

const pubkey = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "base58 pubkey");
/** Plain text only: no angle brackets or control characters. Rendered escaped anyway. */
const plainText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
    .regex(/^[^<>\u0000-\u001f\u007f]*$/, "plain text only");

/** Theme = one accent from the design tokens plus copy. Never raw CSS or colours. */
export const THEME_ACCENTS = ["brass", "signal", "hit", "danger"] as const;
export const themeSchema = z
  .object({
    accent: z.enum(THEME_ACCENTS).optional(),
    tagline: plainText(80).optional(),
  })
  .strict();
export type ModeTheme = z.infer<typeof themeSchema>;

/** A point in the UTC week: day 0 = Sunday ... 6 = Saturday, time "HH:MM". */
const weekPoint = z
  .object({
    day: z.number().int().min(0).max(6),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM"),
  })
  .strict();

/**
 * When a mode opens rounds. `always`: any time inside starts_at..ends_at. `weekly`: only inside
 * one of the UTC windows (a window may wrap past Saturday into Sunday, e.g. Fri 18:00 to
 * Sun 23:59). All times are UTC, so there is no daylight saving.
 */
export const scheduleSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("always") }).strict(),
  z
    .object({
      type: z.literal("weekly"),
      windows: z
        .array(z.object({ from: weekPoint, to: weekPoint }).strict())
        .min(1)
        .max(7),
    })
    .strict(),
]);
export type ModeSchedule = z.infer<typeof scheduleSchema>;

/** One registry row as the API returns it (times in unix seconds). */
export const modeConfigSchema = z
  .object({
    mode: modeIdSchema.exclude(["classic"]),
    pool: pubkey,
    title: plainText(40),
    theme: themeSchema.default({}),
    schedule: scheduleSchema.default({ type: "always" }),
    startsAt: z.number().int().nonnegative().nullable().default(null),
    endsAt: z.number().int().nonnegative().nullable().default(null),
    /** Community owner wallet (community vaults). */
    owner: pubkey.nullable().default(null),
    /** Community id or tournament id (community, tournament vaults). */
    tag: z
      .string()
      .regex(/^[a-z0-9_-]{1,40}$/)
      .nullable()
      .default(null),
    /** Claimed sponsor. The label shows only if an indexed PotFunded from this wallet exists. */
    sponsor: z
      .object({
        wallet: pubkey,
        name: plainText(40),
        url: z
          .url({ protocol: /^https$/ })
          .max(200)
          .optional(),
      })
      .strict()
      .nullable()
      .default(null),
    status: z.enum(MODE_STATUSES).default("draft"),
  })
  .strict()
  .refine((m) => m.startsAt == null || m.endsAt == null || m.endsAt > m.startsAt, {
    message: "endsAt must be after startsAt",
    path: ["endsAt"],
  });
export type ModeConfig = z.infer<typeof modeConfigSchema>;

/**
 * Leg kind of a switched-off call (beginner vaults): always "no", tickets must pick "no".
 * Same value as `LEG_OFF` in chain-v2 (ADR 0004 A); named differently so both exports coexist.
 */
export const OFF_LEG = 4;

/** Bits of the switched-off legs. A ticket's picks must not set any of them. */
export function offLegMask(legs: readonly { kind: number }[]): number {
  return legs.reduce((m, leg, i) => (leg.kind === OFF_LEG ? m | (1 << i) : m), 0);
}

/** pool address -> mode. Build it once (e.g. per isolate, from the registry) and reuse it. */
export type ModeIndex = ReadonlyMap<string, ModeId>;

export function modeIndex(rows: Iterable<{ pool: string; mode: string }>): Map<string, ModeId> {
  const out = new Map<string, ModeId>();
  for (const r of rows) {
    const m = modeIdSchema.safeParse(r.mode);
    if (m.success) out.set(r.pool, m.data);
  }
  return out;
}

/** The mode of a pool. Unknown pools, missing pools and no index all give `classic`. */
export function modeForPool(pool: string | null | undefined, index?: ModeIndex | null): ModeId {
  return (pool && index?.get(pool)) || DEFAULT_MODE;
}

// ---- Schedule evaluator ---------------------------------------------------------------------
// Pure and UTC only. Unix seconds in, unix seconds out. The crank has a JS port
// (ops/mode-schedule.mjs) that a test keeps in step with this one.

export const DAY_SECS = 86_400;
export const WEEK_SECS = 7 * DAY_SECS;
/** 1970-01-01 was a Thursday, so the epoch sits 4 days after a Sunday 00:00 UTC. */
const EPOCH_WEEKDAY = 4;

/** Seconds since Sunday 00:00 UTC of the week containing `t`. */
export function weekOffset(t: number): number {
  return (((t + EPOCH_WEEKDAY * DAY_SECS) % WEEK_SECS) + WEEK_SECS) % WEEK_SECS;
}

function pointOffset(p: { day: number; time: string }): number {
  const [h, m] = p.time.split(":").map(Number) as [number, number];
  return p.day * DAY_SECS + h * 3600 + m * 60;
}

export interface ModeWindow {
  /** Rounds may open now. */
  open: boolean;
  /** Next time it opens (null when open now, or never again). */
  opensAt: number | null;
  /** When the current (or next) open stretch closes; null = no end. */
  closesAt: number | null;
  /** Past `endsAt`: it will never open again. */
  ended: boolean;
}

type Span = [number, number];

/** Open stretches around `ref` (weeks ref-1 .. ref+2), clipped to the bounds and merged. */
function spans(
  schedule: ModeSchedule,
  startsAt: number | null,
  endsAt: number | null,
  ref: number,
): Span[] {
  const lo = startsAt ?? Number.NEGATIVE_INFINITY;
  const hi = endsAt ?? Number.POSITIVE_INFINITY;
  let raw: Span[];
  if (schedule.type === "always") {
    raw = [[lo, hi]];
  } else {
    const weekStart = ref - weekOffset(ref);
    raw = [];
    for (const w of schedule.windows) {
      const from = pointOffset(w.from);
      // `to` names the last open minute: "Sun 23:59" closes at Monday 00:00.
      let len = (pointOffset(w.to) + 60 - from) % WEEK_SECS;
      if (len <= 0) len += WEEK_SECS;
      for (let k = -1; k <= 2; k++) {
        const s = weekStart + k * WEEK_SECS + from;
        raw.push([s, s + len]);
      }
    }
  }
  const clipped = raw
    .map(([s, e]): Span => [Math.max(s, lo), Math.min(e, hi)])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
  const merged: Span[] = [];
  for (const span of clipped) {
    const last = merged[merged.length - 1];
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else merged.push([span[0], span[1]]);
  }
  return merged;
}

const finite = (n: number) => (Number.isFinite(n) ? n : null);

/** Is the mode open at `now`, and when does it next open or close? */
export function modeWindow(
  schedule: ModeSchedule,
  startsAt: number | null,
  endsAt: number | null,
  now: number,
): ModeWindow {
  if (endsAt != null && now >= endsAt) {
    return { open: false, opensAt: null, closesAt: null, ended: true };
  }
  const ref = startsAt != null && startsAt > now ? startsAt : now;
  for (const [s, e] of spans(schedule, startsAt, endsAt, ref)) {
    if (now >= s && now < e)
      return { open: true, opensAt: null, closesAt: finite(e), ended: false };
    if (s > now) return { open: false, opensAt: s, closesAt: finite(e), ended: false };
  }
  return { open: false, opensAt: null, closesAt: null, ended: endsAt != null };
}

/**
 * May the crank open a round that locks at `lockTs`? Only when the mode is open at the lock.
 * The last round locks before `endsAt` and settles normally after it.
 */
export function roundAllowed(
  schedule: ModeSchedule,
  startsAt: number | null,
  endsAt: number | null,
  lockTs: number,
): boolean {
  return modeWindow(schedule, startsAt, endsAt, lockTs).open;
}
