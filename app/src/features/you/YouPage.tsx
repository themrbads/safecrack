import { useState } from "react";
import { Link } from "react-router";
import { Figure } from "../../components/Figure";
import { Pins } from "../../components/Pins";
import { plural, usdc } from "../../lib/format";
import { outcome } from "../../lib/game";
import { useFlag } from "../../lib/flags";
import { useInstall } from "../../lib/useInstall";
import { claimFaucet, sendFeedback } from "../../state/actions";
import { useGame } from "../../state/game";
import { useHistory } from "../../state/history";
import { useUi } from "../../state/ui";
import { ProfileSection } from "../profiles/ProfileSection";
import { Settings } from "../settings/Settings";
import { InvitesEntry } from "../share/InvitePages";
import { WalletSection } from "./WalletSection";

const RESULT = {
  in: () => "Open",
  live: (o: { score?: number | null }) => (o.score == null ? "Locked" : `${o.score} of 5 so far`),
  won: (o: { back?: number }) => `Won ${usdc(o.back ?? 0)}`,
  lost: (o: { score?: number | null }) => `${o.score} of 5`,
  refund: () => "Refunded",
  old: () => "Done",
};

/** The feedback question, once a player has seen three vaults settle. */
function Ask() {
  const [answer, setAnswer] = useState("");
  const busy = useUi((u) => u.busy);
  return (
    <form
      className="ask"
      onSubmit={(e) => {
        e.preventDefault();
        void sendFeedback(answer);
      }}
    >
      <label htmlFor="ask">Would you play this with real money? Why or why not?</label>
      <textarea id="ask" rows={3} value={answer} onChange={(e) => setAnswer(e.target.value)} maxLength={1000} />
      <button type="submit" className="btn btn-ghost" disabled={!answer.trim() || busy}>
        Send answer
      </button>
    </form>
  );
}

export function YouPage() {
  const { s, me } = useGame();
  const { history, asked } = useHistory();
  const busy = useUi((u) => u.busy);
  const communities = useFlag("communities");
  const { canInstall, iosHint, install } = useInstall();
  const outs = history.map((h) => ({ h, o: outcome(h, s) }));
  const counted = outs.filter(({ o }) => o.kind !== "old");
  const spent = counted.length * s.pool.stake;
  const back = counted.reduce((sum, { o }) => sum + (o.back ?? 0), 0);
  const unknown = outs.length - counted.length;
  const low = (me?.usdc ?? 0) < 25e6;
  const labels = s.pool.legs.map((l) => l.label);
  const settledRounds = new Set(outs.filter(({ o }) => ["won", "lost", "refund"].includes(o.kind)).map(({ h }) => h.roundId)).size;
  const feedback = !asked && settledRounds >= 3;
  const profilesOn = useFlag("profiles");
  const assistantOn = useFlag("ai_assistant");

  return (
    <section className="page you">
      <header className="page-head">
        <span className="label">Balance</span>
        <div className="balance-big">
          <Figure value={usdc(me?.usdc ?? 0)} className="big-num" /> <span className="pot-unit">play-USDC</span>
        </div>
      </header>
      {(communities || assistantOn) && (
        <p className="row-actions">
          {communities && (
            <Link to="/communities" className="btn btn-ghost">
              Communities
            </Link>
          )}
          {assistantOn && (
            <Link to="/assistant" className="btn btn-ghost">
              Ask about your calls
            </Link>
          )}
        </p>
      )}
      <dl className="ledger">
        <div>
          <dt>Spent</dt>
          <dd className="num">{usdc(spent)}</dd>
        </div>
        <div>
          <dt>Won back</dt>
          <dd className="num">{usdc(back)}</dd>
        </div>
        <div>
          <dt>Net</dt>
          <dd className="num">
            {back - spent >= 0 ? "+" : "−"}
            {usdc(Math.abs(back - spent))}
          </dd>
        </div>
      </dl>
      {unknown > 0 && <p className="fine">{plural(unknown, "older ticket")} not counted here.</p>}
      {low ? (
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void claimFaucet()}>
          Add 50 play-USDC, free
        </button>
      ) : (
        <p className="fine">Free top-ups open when you're under 25.00.</p>
      )}

      {feedback && <Ask />}

      <h3 className="sub-head">Your tickets</h3>
      {history.length === 0 ? (
        <p className="empty">No tickets yet. Set your five calls on the Vault tab.</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Vault</th>
                <th scope="col">Calls</th>
                <th scope="col" className="r">
                  Result
                </th>
              </tr>
            </thead>
            <tbody>
              {outs
                .slice()
                .reverse()
                .slice(0, 30)
                .map(({ h, o }) => (
                  <tr key={h.sig ?? `${h.roundId}-${h.picks}`}>
                    <th scope="row" className="num">
                      #{h.roundId}
                    </th>
                    <td>
                      <Pins picks={h.picks} result={o.round?.state === 1 ? o.round.result : undefined} small labels={labels} />
                    </td>
                    <td className="r num">{RESULT[o.kind](o)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}

      {profilesOn && <ProfileSection />}
      <Settings />
      <WalletSection />
      <InvitesEntry />
      {(canInstall || iosHint) && (
        <>
          <h3 className="sub-head">Put it on your phone</h3>
          {canInstall ? (
            <button type="button" className="btn btn-ghost" onClick={() => void install()}>
              Install Safecrack
            </button>
          ) : (
            <p className="fine">In Safari, tap Share, then Add to Home Screen. Safecrack opens full screen like an app.</p>
          )}
        </>
      )}
      <p className="fine about">
        <a href={import.meta.env.BASE_URL}>What is Safecrack?</a> · <a href="https://github.com/themrbads/safecrack">Code</a>
      </p>
    </section>
  );
}
