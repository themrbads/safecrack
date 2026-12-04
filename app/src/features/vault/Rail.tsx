import { Vault } from "../../components/Vault";
import type { Draft, GameState } from "../../lib/types";
import { Pot } from "./Pot";
import { RoundRail } from "./RoundRail";

function Held({ s }: { s: GameState }) {
  const held = s.pool.roundsWithoutWin;
  return (
    <div className="held">
      <div className="held-head">
        <span className="label">Held in a row</span>
        <span className="num">
          {held} of {s.pool.valveRounds}
        </span>
      </div>
      <span className="held-pips" aria-hidden="true">
        {Array.from({ length: s.pool.valveRounds }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed pips
          <i key={i} className={i < held ? "on" : ""} />
        ))}
      </span>
      <p className="fine">After {s.pool.valveRounds} held vaults in a row, the best score is paid out.</p>
    </div>
  );
}

/** The right rail on the Vault tab: the door, the pot, every vault in flight. */
export function Rail({ s, now, draft }: { s: GameState; now: number; draft: Draft }) {
  const next = s.taking[0];
  const left = next ? next.lock - now : 0;
  const progress = next ? Math.min(1, Math.max(0, 1 - left / (2 * s.pool.roundSecs))) : null;
  return (
    <aside className="rail" aria-label="This vault">
      <section className="vault-card">
        <div className="vc-door">
          <Vault lamps={draft.map((p) => (p === null ? "" : p ? "y" : "n"))} progress={progress} />
        </div>
        <Pot s={s} round={next} />
      </section>
      <RoundRail s={s} now={now} />
      <Held s={s} />
      <p className="fine odds">About 1 in 32 tickets hit all five, if every call were a coin flip.</p>
    </aside>
  );
}
