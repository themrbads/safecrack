import { useMemo } from "react";
import { track } from "../../lib/analytics";
import type { GameState } from "../../lib/types";
import { useHistory } from "../../state/history";
import { Reveal } from "./Reveal";

/** A vault you played has a result you haven't seen yet: show the reveal. */
export function RevealHost({ s }: { s: GameState }) {
  const { history, seen, markSeen } = useHistory();
  const reveal = useMemo(() => {
    const mine = history.filter((h) => h.pool === s.pool.address);
    const r = s.recent.find((x) => !seen.includes(`${s.pool.address}:${x.id}`) && mine.some((h) => h.roundId === x.id));
    return r ? { round: r, entries: mine.filter((h) => h.roundId === r.id) } : null;
  }, [s, history, seen]);
  if (!reveal) return null;
  return (
    <Reveal
      key={reveal.round.id}
      round={reveal.round}
      s={s}
      entries={reveal.entries}
      onClose={() => markSeen(`${s.pool.address}:${reveal.round.id}`)}
      onDone={(r) => track("reveal_viewed", { round: reveal.round.id, won: r.won, best: r.best, voided: r.voided })}
    />
  );
}
