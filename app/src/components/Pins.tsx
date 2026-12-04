import { FIVE, bit } from "../lib/game";
import type { Draft } from "../lib/types";

/** A finished combination as five pins. With `result`, wrong pins show struck. */
export function Pins({ picks, result, small, labels }: { picks: number; result?: number | null; small?: boolean; labels?: string[] }) {
  return (
    <span
      className={`pins ${small ? "small" : ""}`}
      role="img"
      aria-label={FIVE.map((i) => {
        const wrong = result != null && bit(picks, i) !== bit(result, i);
        return `${labels?.[i] ?? `call ${i + 1}`}: ${bit(picks, i) ? "yes" : "no"}${wrong ? ", missed" : ""}`;
      }).join("; ")}
    >
      {FIVE.map((i) => {
        const yes = bit(picks, i);
        const wrong = result != null && yes !== bit(result, i);
        return (
          <span key={i} className={`pin ${wrong ? "miss" : yes ? "y" : "n"}`}>
            {yes ? "Y" : "N"}
          </span>
        );
      })}
    </span>
  );
}

/** A combination still being set: empty slots for calls not made yet. */
export function DraftPins({ picks }: { picks: Draft }) {
  return (
    <span className="pins" aria-hidden="true">
      {picks.map((p, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: always five fixed slots
        <span key={i} className={`pin ${p === null ? "" : p ? "y" : "n"}`}>
          {p === null ? "" : p ? "Y" : "N"}
        </span>
      ))}
    </span>
  );
}
