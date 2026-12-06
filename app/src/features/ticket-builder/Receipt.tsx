import { Pins } from "../../components/Pins";
import { clock, mmss, money } from "../../lib/format";
import type { GameState, Player, Round } from "../../lib/types";
import type { LastBuy } from "../../state/ui";
import { CurrentModeBadge } from "../modes/ModeBadge";

export function Receipt({
  s,
  me,
  now,
  lastBuy,
  round,
  onShare,
  onAnother,
}: {
  s: GameState;
  me: Player | null;
  now: number;
  lastBuy: LastBuy;
  round: Round;
  onShare: (t: LastBuy) => void;
  onAnother: () => void;
}) {
  const labels = s.pool.legs.map((l) => l.label);
  const status = lastBuy.status ?? "sent";
  return (
    <section className="receipt" aria-labelledby="receipt-h">
      <div className="receipt-head">
        <CurrentModeBadge />
        <span className={`stamp stamp-${status}`}>
          {status === "landed" ? "Locked in" : status === "unknown" ? "Not seen yet" : "Sent"}
        </span>
        <h2 id="receipt-h">
          {status === "landed" ? `Your ticket is in vault #${lastBuy.roundId}` : `Ticket sent to vault #${lastBuy.roundId}`}
        </h2>
      </div>
      {status === "unknown" && (
        <p className="note" role="status">
          We can't see this ticket yet. Don't buy it again. Check Your tickets in a minute.
        </p>
      )}
      <dl className="receipt-list">
        <div>
          <dt>Calls</dt>
          <dd>
            <Pins picks={lastBuy.picks} labels={labels} />
          </dd>
        </div>
        <div>
          <dt>Paid</dt>
          <dd className="num">{money(s.pool.stake)}</dd>
        </div>
        <div>
          <dt>Balance after</dt>
          <dd className="num">{money(me?.usdc ?? 0)}</dd>
        </div>
        <div>
          <dt>Sent at</dt>
          <dd className="num">{clock(lastBuy.at)}</dd>
        </div>
        <div>
          <dt>Vault locks in</dt>
          <dd className="num">{mmss(round.lock - now)}</dd>
        </div>
      </dl>
      <p className="fine">Once it locks, follow your calls on the Live tab. The vault settles about 15 minutes later.</p>
      <div className="row-actions">
        <button type="button" className="btn btn-primary" onClick={() => onShare(lastBuy)}>
          Share so friends can tail it
        </button>
        <button type="button" className="btn btn-ghost" onClick={onAnother}>
          Set another ticket
        </button>
      </div>
    </section>
  );
}
