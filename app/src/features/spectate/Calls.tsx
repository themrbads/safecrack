// The five calls of a vault for a watcher: the crowd's lean while it is open, then each verdict
// landing one by one when the result is in (instant with reduced motion, or when the page opened
// on a vault that had already settled). Aggregates only: no ticket, wallet or player is named.
import { LEGS } from "@safecrack/shared";
import { SPECTATE_LIMITS, type SpectateRound } from "@safecrack/shared/spectate";
import { useEffect, useRef, useState } from "react";
import { Badge } from "../../components/ui";
import { reducedMotion } from "../../lib/game";
import { revealDelay } from "../reveal/Reveal";
import "./spectate.css";

export function Lean({ yesPct }: { yesPct: number | null }) {
  if (yesPct === null) return <p className="sp-lean-note">Crowd lean is hidden for now</p>;
  return (
    <div>
      <div className="sp-lean" role="img" aria-label={`${yesPct}% of tickets say YES, ${100 - yesPct}% say NO`}>
        <span style={{ width: `${yesPct}%` }} />
      </div>
      <p className="sp-lean-note">
        <span>YES {yesPct}%</span>
        <span>NO {100 - yesPct}%</span>
      </p>
    </div>
  );
}

/** How many verdicts to show: all at once unless the vault settles while the page is open. */
function useShown(settled: boolean, address: string): number {
  const was = useRef({ address, settled });
  const [shown, setShown] = useState(settled ? LEGS : 0);
  useEffect(() => {
    const prev = was.current;
    was.current = { address, settled };
    if (!settled) return setShown(0);
    // Opened on a settled vault, or the person asked for less motion: no pacing.
    if (prev.settled || prev.address !== address || reducedMotion()) return setShown(LEGS);
    setShown(0);
  }, [settled, address]);
  useEffect(() => {
    if (!settled || shown >= LEGS || reducedMotion()) return;
    const id = setTimeout(() => setShown(shown + 1), revealDelay(shown, false));
    return () => clearTimeout(id);
  }, [settled, shown]);
  return shown;
}

export function Calls({ round }: { round: SpectateRound }) {
  const settled = round.status === "settled" && round.resultMask !== null;
  const shown = useShown(settled, round.address);
  return (
    <ol aria-label="The five calls" className="sp-calls">
      {round.legs.map((leg, i) => {
        const landed = settled && i < shown && !leg.off;
        return (
          <li className="sp-leg" key={leg.label}>
            <div className="sp-leg-head">
              <span>{leg.label}</span>
              {leg.off ? (
                <Badge tone="neutral">Off</Badge>
              ) : landed ? (
                <Badge tone={leg.result ? "ink" : "outline"} className="sp-verdict sp-flip">
                  {leg.result ? "YES" : "NO"}
                </Badge>
              ) : (
                <Badge tone="outline" className="sp-verdict">
                  {settled ? "…" : round.status === "voided" ? "Void" : "Open"}
                </Badge>
              )}
            </div>
            {!leg.off && <Lean yesPct={leg.yesPct} />}
          </li>
        );
      })}
    </ol>
  );
}

export const LEAN_RULE = `Crowd lean shows once at least ${SPECTATE_LIMITS.leanMinTickets} tickets from ${SPECTATE_LIMITS.leanMinPlayers} players are in, so nobody's calls can be read from it.`;
