import { useEffect, useMemo, useRef, useState } from "react";
import { loadWallet, resetWallet, getState, faucet, buyTicket, short, usdc } from "./chain.js";

const TABS = ["Play", "Tail", "Live", "Wallet"];
const bit = (mask, i) => (mask >> i) & 1;
const score = (picks, mask) => [0, 1, 2, 3, 4].filter((i) => bit(picks, i) === bit(mask, i)).length;
// Tickets in rounds the server is tracking carry a roundId; use them to find your own.
const holds = (s, owner, roundId, picks) =>
  s.tickets.some((t) => t.roundId === roundId && t.owner === owner && t.picks === picks);

function useClock(offset) {
  const [t, setT] = useState(() => Date.now() / 1000 + offset);
  useEffect(() => {
    const id = setInterval(() => setT(Date.now() / 1000 + offset), 1000);
    return () => clearInterval(id);
  }, [offset]);
  return t;
}

function mmss(secs) {
  if (secs <= 0) return "0:00";
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function Picks({ picks, result, small }) {
  return (
    <span className={`chips ${small ? "small" : ""}`}>
      {[0, 1, 2, 3, 4].map((i) => {
        const yes = bit(picks, i);
        const right = result == null ? null : yes === bit(result, i);
        return (
          <span key={i} className={`chip ${yes ? "yes" : "no"} ${right === false ? "miss" : ""}`}>
            {yes ? "Y" : "N"}
          </span>
        );
      })}
    </span>
  );
}

function PotBoard({ s, clock }) {
  const next = s.taking[0];
  const pot = s.pool.carry + (next?.stakes ?? 0);
  return (
    <section className="board">
      <div className="board-label">{next ? `Pot for round #${next.id}` : "Pot"}</div>
      <div className="pot">
        {usdc(pot)}
        <span className="unit">play-USDC</span>
      </div>
      <div className="board-sub">
        {s.pool.carry > 0
          ? `${usdc(s.pool.carry)} rolled over from ${s.pool.roundsWithoutWin} round${s.pool.roundsWithoutWin === 1 ? "" : "s"} with no perfect ticket`
          : "Fresh pot. Nobody has rolled it over yet."}
      </div>
      {s.running && (
        <div className="board-note">
          Round #{s.running.id} is live with {usdc(s.running.stakes)} in it. If nobody gets 5/5, that rolls in too.
        </div>
      )}
      {next && (
        <div className="countdown">
          Tickets close in <b>{mmss(next.lock - clock)}</b>
        </div>
      )}
    </section>
  );
}

function Play({ s, me, clock, onBuy, busy }) {
  const round = s.taking[0];
  const [picks, setPicks] = useState([null, null, null, null, null]);
  if (!round) return <p className="empty">The next round opens in a moment.</p>;
  const mask = picks.reduce((m, p, i) => (p ? m | (1 << i) : m), 0);
  const ready = picks.every((p) => p !== null);
  const owned = ready && holds(s, me?.address, round.id, mask);
  const lean = (i) => {
    if (!round.tickets) return null;
    const yes = round.pickCounts.reduce((sum, c, p) => sum + (bit(p, i) ? c : 0), 0);
    return Math.round((100 * yes) / round.tickets);
  };
  const short$ = (me?.usdc ?? 0) < s.pool.stake;
  return (
    <section>
      <h2 className="section-title">
        Round #{round.id}
        <span className="muted"> · runs {s.pool.roundSecs / 60} min after tickets close</span>
      </h2>
      <ol className="legs">
        {s.pool.legs.map((leg, i) => (
          <li key={i} className="leg">
            <div className="leg-q">
              {leg.label}?
              {lean(i) !== null && <span className="lean">{lean(i)}% of {round.tickets} say yes</span>}
            </div>
            <div className="yn">
              {[true, false].map((v) => (
                <button
                  key={String(v)}
                  className={`yn-btn ${v ? "y" : "n"} ${picks[i] === v ? "on" : ""}`}
                  onClick={() => setPicks(picks.map((p, j) => (j === i ? v : p)))}
                  aria-pressed={picks[i] === v}
                >
                  {v ? "Yes" : "No"}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ol>
      <div className="buy">
        <div className="buy-line">
          {ready ? <Picks picks={mask} /> : <span className="muted">Pick all five</span>}
          <span className="muted">
            {ready && round.pickCounts[mask] > 0 ? `${round.pickCounts[mask]} already on this` : ready ? "Nobody has this yet" : ""}
          </span>
        </div>
        <button
          className="primary"
          disabled={!ready || busy || owned || short$}
          onClick={() => onBuy({ roundId: round.id, picks: mask })}
        >
          {owned ? "You have this ticket" : short$ ? "Get play-USDC first" : `Buy ticket · ${usdc(s.pool.stake)} play-USDC`}
        </button>
        <p className="fine">
          Get all 5 right and split the pot with the other perfect tickets. Nobody does? The whole pot rolls into the next round.
        </p>
      </div>
    </section>
  );
}

function Tail({ s, me, onBuy, busy }) {
  const takingIds = new Set(s.taking.map((r) => r.id));
  const originals = s.tickets.filter((t) => takingIds.has(t.roundId) && !t.poster && t.owner !== me?.address);
  if (!originals.length) return <p className="empty">No tickets to tail yet. Buy one and others can tail you.</p>;
  const tailsOf = (t) => s.tickets.filter((x) => x.poster === t.owner && x.round === t.round && x.picks === t.picks).length;
  return (
    <section>
      <h2 className="section-title">Tail a ticket</h2>
      <p className="fine">
        One tap copies their five picks. If you win, they get {s.pool.posterCutBps / 100}% of your share for the call.
      </p>
      <ul className="tails">
        {originals.map((t) => {
          const have = holds(s, me?.address, t.roundId, t.picks);
          const lock = s.taking.find((r) => r.id === t.roundId)?.lock;
          return (
            <li key={t.address} className="tail">
              <div>
                <div className="tail-who">
                  {short(t.owner)} <span className="muted">· round #{t.roundId}</span>
                </div>
                <Picks picks={t.picks} small />
                <div className="muted small">{tailsOf(t) ? `${tailsOf(t)} tailing` : "No tails yet"}</div>
              </div>
              <button
                className="secondary"
                disabled={busy || have || (me?.usdc ?? 0) < s.pool.stake || (lock && lock <= s.now)}
                onClick={() => onBuy({ roundId: t.roundId, picks: t.picks, poster: t.owner })}
              >
                {have ? "Have it" : "Tail"}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Live({ s, me, clock }) {
  const r = s.running;
  const myLive = r ? s.tickets.filter((t) => t.roundId === r.id && t.owner === me?.address) : [];
  const move = (i, key) => {
    const st = r?.start?.[i]?.price;
    const now = s.prices[key]?.price;
    return st && now ? ((now - st) / st) * 100 : null;
  };
  return (
    <section>
      {r ? (
        <>
          <h2 className="section-title">
            Round #{r.id} is live <span className="muted">· ends in {mmss(r.end - clock)}</span>
          </h2>
          {r.liveMask == null ? (
            <p className="empty">Waiting for the start prices from Pyth…</p>
          ) : (
            <>
              <div className="prices">
                {[["SOL", 0], ["BTC", 1]].map(([k, i]) => (
                  <div key={k} className="price">
                    <span>{k}</span>
                    <b>${s.prices[k].price.toLocaleString(undefined, { maximumFractionDigits: 2 })}</b>
                    <span className={move(i, k) >= 0 ? "up" : "down"}>
                      {move(i, k) >= 0 ? "+" : ""}
                      {move(i, k).toFixed(3)}%
                    </span>
                  </div>
                ))}
              </div>
              <ol className="legs live">
                {s.pool.legs.map((leg, i) => (
                  <li key={i} className="leg">
                    <div className="leg-q">{leg.label}?</div>
                    <span className={`now ${bit(r.liveMask, i) ? "y" : "n"}`}>{bit(r.liveMask, i) ? "Yes right now" : "No right now"}</span>
                  </li>
                ))}
              </ol>
              {myLive.length > 0 && (
                <div className="mine">
                  <div className="section-title small">Your tickets in this round</div>
                  {myLive.map((t) => (
                    <div key={t.address} className="mine-row">
                      <Picks picks={t.picks} result={r.liveMask} small />
                      <b className={score(t.picks, r.liveMask) === 5 ? "hit" : ""}>{score(t.picks, r.liveMask)}/5 right now</b>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      ) : (
        <p className="empty">No round is running yet. The first one starts when tickets close.</p>
      )}
      <h2 className="section-title">Results</h2>
      {s.recent.length === 0 && <p className="empty">No finished rounds yet.</p>}
      <ul className="results">
        {s.recent.map((x) => (
          <li key={x.id} className="result">
            <div>
              <b>#{x.id}</b> {x.state === 2 ? <span className="muted">voided, stakes refunded</span> : <Picks picks={x.result} small />}
            </div>
            <div className="small">
              {x.state === 2
                ? ""
                : x.winners > 0
                  ? `${x.winners} ${x.paidScore === 5 ? "perfect" : `best (${x.paidScore}/5)`} ticket${x.winners === 1 ? "" : "s"} split ${usdc(x.pot)}`
                  : `No 5/5. ${usdc(x.pot)} rolled over`}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Wallet({ wallet, me, onFaucet, onReset, busy }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <section>
      <h2 className="section-title">Your wallet</h2>
      <div className="wallet">
        <div className="muted small">Address</div>
        <div className="mono">{wallet.publicKey.toBase58()}</div>
        <div className="muted small">Balance</div>
        <div className="big">{usdc(me?.usdc ?? 0)} play-USDC</div>
      </div>
      <button className="primary" disabled={busy} onClick={onFaucet}>
        Get 50 play-USDC
      </button>
      <p className="fine">
        This is a throwaway wallet kept in this browser, on Solana devnet. Play money only. You never need SOL: Potshot pays the network fees.
      </p>
      {confirm ? (
        <div className="confirm">
          <span>Start over with a new wallet? Tickets on this one stay with it.</span>
          <button className="secondary" onClick={() => (setConfirm(false), onReset())}>Yes, new wallet</button>
          <button className="ghost" onClick={() => setConfirm(false)}>Cancel</button>
        </div>
      ) : (
        <button className="ghost" onClick={() => setConfirm(true)}>New wallet</button>
      )}
    </section>
  );
}

export default function App() {
  const [wallet, setWallet] = useState(loadWallet);
  const [s, setS] = useState(null);
  const [err, setErr] = useState(null);
  const [tab, setTab] = useState("Play");
  const [toast, setToast] = useState(null);
  const [busy, setBusy] = useState(false);
  const offset = useRef(0);
  const owner = wallet.publicKey.toBase58();

  async function refresh() {
    try {
      const st = await getState(owner);
      offset.current = st.now - Date.now() / 1000;
      setS(st);
      setErr(null);
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 4000);
    return () => clearInterval(id);
  }, [owner]);

  const clock = useClock(offset.current);
  const me = useMemo(() => (s?.me ? { ...s.me, address: owner } : null), [s, owner]);

  function say(text, kind = "ok") {
    setToast({ text, kind });
    setTimeout(() => setToast(null), 4500);
  }

  async function onBuy(args) {
    setBusy(true);
    try {
      await buyTicket(wallet, { programId: s.programId, ...args });
      say(args.poster ? "Tailed. Good luck to you both." : "Ticket in. Good luck.");
      setTimeout(refresh, 1500);
    } catch (e) {
      say(e.message, "bad");
    } finally {
      setBusy(false);
    }
  }

  async function onFaucet() {
    setBusy(true);
    try {
      await faucet(owner);
      say("50 play-USDC on the way.");
      setTimeout(refresh, 2000);
    } catch (e) {
      say(e.message, "bad");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          Potshot<span className="dev">devnet</span>
        </div>
        <button className="balance" onClick={() => setTab("Wallet")}>
          {usdc(me?.usdc ?? 0)} <span>play-USDC</span>
        </button>
      </header>

      {!s && !err && <p className="empty">Loading the pot…</p>}
      {err && !s && <p className="empty bad">Can't reach the Potshot server. {err}</p>}

      {s && (
        <main>
          {tab !== "Wallet" && <PotBoard s={s} clock={clock} />}
          {me && !me.hasTokenAccount && tab !== "Wallet" && (
            <button className="banner" onClick={onFaucet} disabled={busy}>
              New here? Tap to get 50 play-USDC and buy your first ticket.
            </button>
          )}
          {tab === "Play" && <Play s={s} me={me} clock={clock} onBuy={onBuy} busy={busy} />}
          {tab === "Tail" && <Tail s={s} me={me} onBuy={onBuy} busy={busy} />}
          {tab === "Live" && <Live s={s} me={me} clock={clock} />}
          {tab === "Wallet" && (
            <Wallet wallet={wallet} me={me} onFaucet={onFaucet} onReset={() => setWallet(resetWallet())} busy={busy} />
          )}
        </main>
      )}

      {toast && <div className={`toast ${toast.kind}`} role="status">{toast.text}</div>}

      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t} className={t === tab ? "on" : ""} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </nav>
    </div>
  );
}
