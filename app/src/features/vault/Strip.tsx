import { mmss, usdc } from "../../lib/format";
import { LAST_CALL } from "../../lib/game";
import type { GameState } from "../../lib/types";

/** Phones: the one line that matters above the calls. The full rail sits below them. */
export function Strip({ s, now }: { s: GameState; now: number }) {
  const next = s.taking[0];
  if (!next) return null;
  const left = next.lock - now;
  return (
    <div className="strip">
      <span className="num">Vault #{next.id}</span>
      {left > 0 ? (
        <span className={`strip-timer ${left < LAST_CALL ? "is-last" : ""}`}>
          Closes in <b className="num">{mmss(left)}</b>
        </span>
      ) : (
        <span className="strip-timer is-locking">Locking…</span>
      )}
      <span className="strip-pot">
        <b className="num">{usdc(s.pool.carry + next.stakes)}</b> in the pot
      </span>
    </div>
  );
}
