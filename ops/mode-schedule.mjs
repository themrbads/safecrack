// When may the crank open a round in a vault-mode pool? A plain-JS port of `roundAllowed` in
// packages/shared/src/modes.ts (the crank runs without the TS workspace). UTC only.
// packages/shared/src/mode-schedule-parity.test.ts checks both give the same answers.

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

/** Mode pools the crank should drive: everything in `modePools` that is not a draft or retired. */
export function modePoolsOf(deployment) {
  return (deployment?.modePools ?? []).filter((p) => p.status !== "draft" && !p.retired);
}
