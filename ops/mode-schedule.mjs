// When may the crank open a round in a vault-mode pool? A plain-JS port of `roundAllowed` in
// packages/shared/src/modes.ts (the crank runs without the TS workspace). UTC only.
// packages/shared/src/mode-schedule.test.ts checks both give the same answers.

const DAY = 86_400;
const WEEK = 7 * DAY;

const weekOffset = (t) => (((t + 4 * DAY) % WEEK) + WEEK) % WEEK; // 1970-01-01 was a Thursday

const pointOffset = ({ day, time }) => {
  const [h, m] = time.split(":").map(Number);
  return day * DAY + h * 3600 + m * 60;
};

/** True when `lockTs` falls inside the mode's bounds and (for `weekly`) one of its windows. */
export function roundAllowed(schedule, startsAt, endsAt, lockTs) {
  if (startsAt != null && lockTs < startsAt) return false;
  if (endsAt != null && lockTs >= endsAt) return false;
  if (!schedule || schedule.type === "always") return true;
  if (schedule.type !== "weekly") return false;
  const off = weekOffset(lockTs);
  return schedule.windows.some((w) => {
    const from = pointOffset(w.from);
    let len = (pointOffset(w.to) + 60 - from) % WEEK;
    if (len <= 0) len += WEEK;
    return (off - from + WEEK) % WEEK < len;
  });
}

/** The most live (non-ended) mode pools at once. Same number as `MAX_LIVE_POOLS` in packages/shared/src/modes.ts. */
export const MAX_LIVE_POOLS = 3;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const STATUSES = new Set(["draft", "live", "ended"]);

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const okPoint = (x) => x && Number.isInteger(x.day) && x.day >= 0 && x.day <= 6 && typeof x.time === "string" && TIME.test(x.time);
const okTs = (t) => t == null || (Number.isInteger(t) && t >= 0);

/** Why a schedule can't be used by `roundAllowed`, or null. No schedule means always open. */
export function badSchedule(schedule) {
  if (schedule == null || schedule.type === "always") return null;
  if (schedule.type !== "weekly") return `schedule type "${schedule.type}" is not always or weekly`;
  if (!Array.isArray(schedule.windows) || schedule.windows.length === 0) return "weekly schedule has no windows";
  if (!schedule.windows.every((w) => w && okPoint(w.from) && okPoint(w.to))) return "a weekly window needs from and to as { day 0-6, time HH:MM }";
  return null;
}

/** Why a `modePools` entry can't be used, or null when it is fine. */
export function badModePool(p) {
  if (!p || typeof p !== "object") return "not an object";
  if (typeof p.address !== "string" || !BASE58.test(p.address)) return "address is not a base58 key";
  if (typeof p.vault !== "string" || !BASE58.test(p.vault)) return "vault is not a base58 key";
  if (!Number.isInteger(p.poolId) || p.poolId < 0) return "poolId is not a whole number";
  if (typeof p.mode !== "string" || !p.mode) return "mode is missing";
  if (!STATUSES.has(p.status)) return `status "${p.status}" is not draft, live or ended`;
  if (!okTs(p.startsAt) || !okTs(p.endsAt)) return "startsAt and endsAt must be unix seconds or null";
  if (p.startsAt != null && p.endsAt != null && p.endsAt <= p.startsAt) return "endsAt is not after startsAt";
  return badSchedule(p.schedule);
}

/**
 * Mode pools the crank should drive: valid entries that are not drafts. One malformed entry must
 * never stop the crank, so bad and duplicate entries are reported to `warn` and skipped.
 */
export function modePoolsOf(deployment, warn = () => {}) {
  const seen = new Set([deployment?.cryptoPool?.address, deployment?.sportsPool?.address].filter(Boolean));
  const out = [];
  for (const [i, p] of (Array.isArray(deployment?.modePools) ? deployment.modePools : []).entries()) {
    const why = badModePool(p) ?? (seen.has(p.address) ? "address is listed twice" : null);
    if (why) {
      warn(`modePools[${i}] skipped: ${why}`);
      continue;
    }
    seen.add(p.address);
    if (p.status !== "draft" && !p.retired) out.push(p);
  }
  return out;
}

/**
 * Which mode pools may open new rounds. A pool is "ended" when devnet.json or the registry says so,
 * and a registry "draft" also stops it (the admin took it back). At most `max` of the rest may open;
 * the others only finish rounds already open. `registry` is a Map of pool address -> status, or null
 * when the registry could not be read (then devnet.json alone decides).
 */
export function openablePools(modes, registry, max = MAX_LIVE_POOLS, warn = () => {}) {
  const open = new Set();
  for (const p of modes) {
    const r = registry?.get(p.address);
    if (p.status === "ended" || r === "ended" || r === "draft") continue;
    if (open.size >= max) {
      warn(`${p.mode} pool ${p.poolId} not opened: already ${max} live mode pools`);
      continue;
    }
    open.add(p.address);
  }
  return open;
}

// Round accounts are never closed, so every round the crank opens costs its rent for good (ADR 0012 F).
export const ROUND_RENT_SOL = 0.0031;
export const MIN_OPS_SOL = 2; // below this the crank opens no mode rounds (the classic game comes first)
export const IDLE_GAP_SECS = 2 * 3600; // an empty, unfunded pool offers one round per 2 hours
export const FUNDED_GAP_SECS = 3600; // a funded but unplayed pool offers one per hour
/** MIN_OPS_SOL from the environment: a positive number, else `fallback`. "", "0", "2 SOL" would otherwise switch the floor off. */
export function parseMinOpsSol(raw, fallback = MIN_OPS_SOL, warn = () => {}) {
  if (raw == null) return fallback;
  const n = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(n) || n <= 0) {
    warn(`MIN_OPS_SOL="${raw}" is not a positive number, using ${fallback}`);
    return fallback;
  }
  return n;
}
export const ACTIVITY_LOOKBACK = 4; // rounds looked at for "did anyone play"

/**
 * May the crank open the round that locks at `lockTs`? Cheap and pure.
 *   recentTickets  tickets across the last few opened rounds
 *   carry          pot carried into the next round (a sponsor's fund_pot lands here)
 *   lastLockTs     lock time of the last round opened, or null for a new pool
 * A played pool opens every round. Otherwise rounds are spaced by a gap, so an empty pool costs a
 * few rounds' rent a day instead of one per round.
 */
export function mayOpenRound({ lockTs, lastLockTs, recentTickets, carry }) {
  if (recentTickets > 0 || lastLockTs == null) return true;
  const gap = carry > 0 ? FUNDED_GAP_SECS : IDLE_GAP_SECS;
  return lockTs - lastLockTs >= gap;
}

/** SOL of round rent per day for a pool opening a round every `roundSecs`. */
export const rentPerDay = (roundSecs) => (86_400 / roundSecs) * ROUND_RENT_SOL;
