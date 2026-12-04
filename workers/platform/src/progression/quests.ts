// Owned by workstream: progression. Quest progress from a period's aggregates (pure).
// Progress is never reported by the client: the evaluator builds the aggregates from tickets.
import { ACCURACY_MIN_CALLS, type QuestDef } from "@safecrack/shared";
import type { PeriodAgg } from "./fold";

export interface QuestStatus {
  progress: number;
  done: boolean;
  /** Can't be done in this period (no reference to beat, or the feature isn't live). */
  locked: boolean;
  note?: string;
}

/** `external`: count of external events (community, tournament) in the period. */
export function questStatus(q: QuestDef, agg: PeriodAgg | undefined, external = 0): QuestStatus {
  const a = agg;
  const t = q.target;
  const of = (n: number) => ({ progress: Math.min(n, t), done: n >= t, locked: false });
  switch (q.measure) {
    case "rounds":
      return of(a?.rounds ?? 0);
    case "days":
      return of(a?.days ?? 0);
    case "run":
      return of(a?.maxRun ?? 0);
    case "special":
      return of(a?.special ?? 0);
    case "events":
      return q.since === null
        ? { progress: 0, done: false, locked: true, note: "Coming soon" }
        : of(external);
    case "beatBest": {
      const ref = a?.ref?.[0];
      if (ref === undefined || ref === null)
        return { progress: 0, done: false, locked: !!a, note: "Play a day first, then beat it" };
      const now = a?.correct ?? 0;
      return {
        progress: now > ref ? 1 : 0,
        done: now > ref,
        locked: false,
        note: `Beat ${ref} correct calls`,
      };
    }
    case "beatAccuracy": {
      const ref = a?.ref;
      if (!ref || (ref[1] ?? 0) < ACCURACY_MIN_CALLS)
        return {
          progress: 0,
          done: false,
          locked: !!a,
          note: `Needs ${ACCURACY_MIN_CALLS}+ calls last week`,
        };
      const [rc, rn] = ref as [number, number];
      const c = a?.correct ?? 0;
      const n = a?.calls ?? 0;
      const done = n >= ACCURACY_MIN_CALLS && c * rn > rc * n;
      return {
        progress: done ? 1 : 0,
        done,
        locked: false,
        note: `Beat ${Math.round((rc / rn) * 100)}% with ${ACCURACY_MIN_CALLS}+ calls`,
      };
    }
  }
}
