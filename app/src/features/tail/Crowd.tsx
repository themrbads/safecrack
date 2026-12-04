import type { CSSProperties } from "react";
import { FIVE, bit, yesShare } from "../../lib/game";
import { plural, two } from "../../lib/format";
import type { Leg, Round } from "../../lib/types";

/** Yes and no shares per call: how the crowd leans on each of the five. */
function Leans({ round, legs }: { round: Round; legs: Leg[] }) {
  return (
    <ol className="crowd-leans" aria-label={`How ${plural(round.tickets, "ticket")} called each of the five`}>
      {legs.map((leg, i) => {
        const yes = yesShare(round, i, 1);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: the five calls are positional
          <li key={i}>
            <span className="call-n num" aria-hidden="true">
              {two(i)}
            </span>
            <span className="crowd-q">{leg.label}?</span>
            {yes === null ? (
              <span className="fine">No tickets yet</span>
            ) : (
              <>
                <span className="lean-bar" style={{ "--yes": `${yes}%` } as CSSProperties} aria-hidden="true" />
                <span className="num crowd-pct">
                  Yes {yes}% · No {100 - yes}%
                </span>
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** All 32 combinations for the open vault, shaded by how many tickets hold each. */
export function Crowd({ round, mine, legs }: { round: Round; mine: number | null; legs: Leg[] }) {
  const counts = Array.from({ length: 32 }, (_, m) => round.pickCounts[m] ?? 0);
  const max = Math.max(1, ...counts);
  const used = counts.filter(Boolean).length;
  return (
    <figure className="crowd">
      <Leans round={round} legs={legs} />
      <div className="crowd-grid" role="img" aria-label={`${plural(round.tickets, "ticket")} spread over ${used} of 32 combinations`}>
        {counts.map((c, m) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: the 32 combinations are positional
            key={m}
            className={`${m === mine ? "is-mine" : ""} ${c ? "has" : ""}`}
            style={{ "--heat": c / max } as CSSProperties}
            title={plural(c, "ticket")}
          >
            <span className="crowd-pins">
              {FIVE.map((i) => (
                <i key={i} className={bit(m, i) ? "y" : "n"} />
              ))}
            </span>
            <b className="num">{c || ""}</b>
          </span>
        ))}
      </div>
      <figcaption className="fine">
        {round.tickets
          ? `${plural(round.tickets, "ticket")} on ${used} of 32 combinations in vault #${round.id}. Each cell shows its five calls, filled for yes.`
          : `No tickets in vault #${round.id} yet. Each cell is one of the 32 combinations.`}
        {mine != null && " Yours is outlined."}
      </figcaption>
    </figure>
  );
}
