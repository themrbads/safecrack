import { Chip } from "../../components/Chip";
import { Pins } from "../../components/Pins";
import { dollars, mmss, pct, plural, two, usdc } from "../../lib/format";
import { bit, evidence, outcome, roundStatus, score } from "../../lib/game";
import { FEEDS } from "../../lib/types";
import { useGame } from "../../state/game";
import { useHistory } from "../../state/history";

function PastVaults() {
  const { s } = useGame();
  const history = useHistory((h) => h.history);
  const labels = s.pool.legs.map((l) => l.label);
  const myIn = (roundId: number) => history.filter((h) => h.roundId === roundId && h.pool === s.pool.address);
  return (
    <>
      <h3 className="sub-head">Past vaults</h3>
      {s.recent.length === 0 ? (
        <p className="empty">No vaults settled yet. The first result lands about 15 minutes after the first lock.</p>
      ) : (
        <div className="table-wrap">
          <table className="table past">
            <thead>
              <tr>
                <th scope="col">Vault</th>
                <th scope="col">Result</th>
                <th scope="col">What happened</th>
                <th scope="col" className="past-you-col">
                  You
                </th>
              </tr>
            </thead>
            <tbody>
              {s.recent.map((x) => {
                const my = myIn(x.id).map((h) => outcome(h, s));
                const won = my.reduce((a, o) => a + (o.kind === "won" ? o.back : 0), 0);
                const you = won > 0 ? `+${usdc(won)}` : my.length ? `${Math.max(...my.map((o) => o.score ?? 0))} of 5` : "–";
                return (
                  <tr key={x.id}>
                    <th scope="row" className="num past-id">
                      #{x.id}
                      <Chip status={roundStatus(x, s)} />
                    </th>
                    <td>{x.state === 1 && x.result != null ? <Pins picks={x.result} small labels={labels} /> : "–"}</td>
                    <td className="num">
                      {x.state === 2
                        ? "A price was late. Every ticket was refunded."
                        : x.winners > 0
                          ? `${plural(x.winners, "ticket")} split ${usdc(x.pot)}${x.paidScore < 5 ? ` (best score ${x.paidScore} of 5)` : ""}`
                          : `${usdc(x.pot)} carried over`}
                      {you !== "–" && <span className="past-you">You: {you}</span>}
                    </td>
                    <td className="num past-you-col">{you}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function LivePage() {
  const { s, me, now } = useGame();
  const r = s.running;
  const labels = s.pool.legs.map((l) => l.label);
  const mine = r ? s.tickets.filter((t) => t.roundId === r.id && t.owner === me?.address) : [];
  const move = (i: number) => {
    const st = r?.start?.[i]?.price;
    const feed = FEEDS[i];
    const cur = feed ? s.prices[feed]?.price : undefined;
    return st && cur ? ((cur - st) / st) * 100 : null;
  };
  const starting = r && r.liveMask == null;
  const settling = r && !starting && now >= r.end;

  return (
    <section className="page live">
      {r ? (
        <>
          <header className="page-head live-head">
            <h2>
              Vault #{r.id}
              <Chip status={{ kind: "locked", text: "Locked" }} />
            </h2>
            <span className="live-timer">
              <span className="live-dot" aria-hidden="true" />
              {settling ? "Settling now" : "Settles in"} {!settling && <b className="num">{mmss(r.end - now)}</b>}
            </span>
          </header>
          {starting || r.liveMask == null ? (
            <div className="note">
              <p>
                Locked. Waiting for the Pyth start prices, which can take up to {Math.round(s.pool.priceWindowSecs / 60)} minutes after the
                lock.
              </p>
              <span className="thin-bar" aria-hidden="true">
                <i style={{ width: `${Math.min(100, (100 * (now - r.lock)) / s.pool.priceWindowSecs)}%` }} />
              </span>
            </div>
          ) : (
            <>
              {settling && <p className="note">Time is up. Waiting for the closing prices to settle the vault.</p>}
              <div className="live-grid">
                <div className="table-wrap">
                  <table className="table">
                    <caption className="label">Prices since the lock</caption>
                    <thead>
                      <tr>
                        <th scope="col">Asset</th>
                        <th scope="col" className="r">
                          Start
                        </th>
                        <th scope="col" className="r">
                          Now
                        </th>
                        <th scope="col" className="r">
                          Change
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {FEEDS.map((k, i) => {
                        const start = r.start?.[i]?.price;
                        const cur = s.prices[k]?.price;
                        const m = move(i);
                        return (
                          <tr key={k}>
                            <th scope="row">{k}</th>
                            <td className="r num">{start ? dollars(start) : "–"}</td>
                            <td className="r num">{cur ? dollars(cur) : "–"}</td>
                            <td className="r num">{m == null ? "–" : pct(m, 3)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="table-wrap">
                  <table className="table">
                    <caption className="label">The five calls so far</caption>
                    <tbody>
                      {s.pool.legs.map((leg, i) => {
                        const y = bit(r.liveMask ?? 0, i);
                        return (
                          // biome-ignore lint/suspicious/noArrayIndexKey: the five calls are positional
                          <tr key={i}>
                            <td className="num call-n">{two(i)}</td>
                            <th scope="row">
                              {leg.label}?<span className="fine num evidence">{evidence(leg, move)}</span>
                            </th>
                            <td className="r">
                              <span className={`pin ${y ? "y" : "n"}`} aria-hidden="true">
                                {y ? "Y" : "N"}
                              </span>
                              <span className="so-far">{y ? "Yes" : "No"} so far</span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
              {mine.length > 0 && (
                <div className="mine">
                  <span className="label">Your tickets</span>
                  {mine.map((t) => (
                    <div key={t.address} className="mine-row">
                      <Pins picks={t.picks} result={r.liveMask} small labels={labels} />
                      <span className="num">{score(t.picks, r.liveMask ?? 0)} of 5 matching so far</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      ) : (
        <header className="page-head">
          <h2>Live</h2>
          <p className="empty">No vault is locked yet. The first one starts when the open vault closes.</p>
        </header>
      )}

      <PastVaults />
    </section>
  );
}
