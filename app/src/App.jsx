import { useEffect, useMemo, useRef, useState } from "react";
import { loadWallet, resetWallet, faucet, buyTicket, sendFeedback } from "./chain.js";
import { getState, usdc, short, mmss, explorer } from "./api.js";
import { renderRoll } from "./roll.js";

const TABS = ["Play", "Tail", "Live", "You"];
const FEEDS = ["SOL", "BTC"];
const bit = (mask, i) => (mask >> i) & 1;
const score = (picks, mask) => [0, 1, 2, 3, 4].filter((i) => bit(picks, i) === bit(mask, i)).length;
const holds = (s, owner, roundId, picks) =>
  s.tickets.some((t) => t.roundId === roundId && t.owner === owner && t.picks === picks);

// ---------- small storage helpers (every access may throw in private mode) ----------
function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

/** What a ticket you bought came to, from the rounds the server reports. */
function outcome(entry, s) {
  if (entry.pool !== s.pool.address) return { kind: "old" };
  if (s.taking.some((r) => r.id === entry.roundId)) return { kind: "in" };
  if (s.running?.id === entry.roundId)
    return { kind: "live", score: s.running.liveMask == null ? null : score(entry.picks, s.running.liveMask) };
  const r = s.recent.find((x) => x.id === entry.roundId);
  if (!r) return { kind: "old" };
  if (r.state === 2) return { kind: "refund", back: s.pool.stake, round: r };
  const sc = score(entry.picks, r.result);
  if (r.winners > 0 && sc === r.paidScore) {
    const cut = entry.poster ? Math.floor((r.share * s.pool.posterCutBps) / 10_000) : 0;
    return { kind: "won", back: r.share - cut, score: sc, round: r };
  }
  return { kind: "lost", back: 0, score: sc, round: r };
}

function legHelp(leg) {
  const a = FEEDS[leg.a];
  if (leg.kind === 0) return `Yes if ${a} is higher at the end of the round than at the lock.`;
  if (leg.kind === 1) return `Yes if ${a}'s percent change from lock to end is bigger than ${FEEDS[leg.b]}'s.`;
  if (leg.kind === 2) return `Yes if ${a} moves more than ${(leg.bps / 100).toFixed(2)}% between lock and end, up or down.`;
  return "Settled by the resolver from the posted source.";
}

function useNow(offset) {
  const [t, setT] = useState(() => Date.now() / 1000 + offset);
  useEffect(() => {
    const id = setInterval(() => setT(Date.now() / 1000 + offset), 1000);
    return () => clearInterval(id);
  }, [offset]);
  return t;
}

// ---------- pieces ----------
function Roll({ value, className }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) renderRoll(ref.current, value);
  }, [value]);
  return <span ref={ref} className={className} role="img" />;
}

function Icon({ name }) {
  const paths = {
    Play: "M5 4h14v16H5z M9 9h6 M9 13h6 M9 17h3",
    Tail: "M8 4h9a3 3 0 0 1 3 3v9 M4 8h10a2 2 0 0 1 2 2v10H6a2 2 0 0 1-2-2z",
    Live: "M3 17l5-6 4 3 6-8 3 3",
    You: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21a8 8 0 0 1 16 0",
  };
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="icon">
      <path d={paths[name]} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Picks({ picks, result, small, labels }) {
  return (
    <span className={`chips ${small ? "small" : ""}`} role="img" aria-label={[0, 1, 2, 3, 4].map((i) => `${labels?.[i] ?? `call ${i + 1}`}: ${bit(picks, i) ? "yes" : "no"}`).join(", ")}>
      {[0, 1, 2, 3, 4].map((i) => {
        const yes = bit(picks, i);
        const wrong = result != null && yes !== bit(result, i);
        return (
          <span key={i} className={`chip ${yes ? "yes" : "no"} ${wrong ? "miss" : ""}`}>
            {yes ? "Y" : "N"}
          </span>
        );
      })}
    </span>
  );
}

function PotBoard({ s, now }) {
  const next = s.taking[0];
  const pot = s.pool.carry + (next?.stakes ?? 0);
  return (
    <section className="board" aria-label="Current pot">
      <div className="board-row">
        <span className="board-label">{next ? `Pot · round #${next.id}` : "Pot"}</span>
        {next && (
          <span className="board-close">
            closes in <b className="num">{mmss(next.lock - now)}</b>
          </span>
        )}
      </div>
      <div className="pot">
        <Roll value={usdc(pot)} className="pot-num" />
        <span className="unit">play-USDC</span>
      </div>
      <p className="board-sub">
        {s.pool.carry > 0
          ? `${usdc(s.pool.carry)} rolled over from ${s.pool.roundsWithoutWin} round${s.pool.roundsWithoutWin === 1 ? "" : "s"} with no perfect ticket.`
          : next?.tickets
            ? `${next.tickets} ticket${next.tickets === 1 ? "" : "s"} in so far.`
            : "Fresh pot. Be the first ticket in."}
      </p>
    </section>
  );
}

// ---------- tabs ----------
function Play({ s, me, now, onBuy, step, lastBuy, onShare, onAnother, funding }) {
  const round = s.taking[0];
  const [draft, setDraft] = useState(() => readJson("potshot.draft.v1", { picks: [null, null, null, null, null] }));
  const [help, setHelp] = useState(null);
  const picks = draft.picks;
  useEffect(() => writeJson("potshot.draft.v1", draft), [draft]);

  if (!round) return <p className="empty">The next round opens in a moment.</p>;
  if (lastBuy && lastBuy.roundId === round.id)
    return (
      <section className="stamp" aria-live="polite">
        <div className="stamp-mark" aria-hidden="true">✓</div>
        <h2>Ticket in</h2>
        <p className="muted">Round #{lastBuy.roundId} · the pot just grew by {usdc(s.pool.stake)}.</p>
        <Picks picks={lastBuy.picks} labels={s.pool.legs.map((l) => l.label)} />
        <p className="fine">Tickets close in {mmss(round.lock - now)}. Then watch it run on the Live tab.</p>
        <div className="stack">
          <button className="primary" onClick={() => onShare(lastBuy)}>
            Share so friends can tail it
          </button>
          <button className="ghost" onClick={onAnother}>
            Make another ticket
          </button>
        </div>
      </section>
    );

  const picked = picks.filter((p) => p !== null).length;
  const ready = picked === 5;
  const mask = picks.reduce((m, p, i) => (p ? m | (1 << i) : m), 0);
  const owned = ready && holds(s, me?.address, round.id, mask);
  const broke = (me?.usdc ?? 0) < s.pool.stake;
  const busy = step !== null;
  const already = ready ? round.pickCounts[mask] : 0;
  const set = (i, v) => setDraft({ picks: picks.map((p, j) => (j === i ? v : p)) });
  const label = busy
    ? { preparing: "Preparing your ticket…", signing: "Signing…", sending: "Sending to Solana…" }[step]
    : !ready
      ? `Pick ${5 - picked} more`
      : owned
        ? "You already have this ticket"
        : broke
          ? funding === "working" || funding === "done"
            ? "Adding your play-USDC…"
            : "Get play-USDC first (You tab)"
          : `Buy ticket · ${usdc(s.pool.stake)} play-USDC`;

  return (
    <section aria-labelledby="play-h">
      <div className="section-head">
        <h2 id="play-h">Make your five calls</h2>
        <span className="progress num" aria-live="polite">
          {picked}/5
        </span>
      </div>
      <div className="meter" aria-hidden="true">
        <i style={{ width: `${picked * 20}%` }} />
      </div>
      <ol className="legs">
        {s.pool.legs.map((leg, i) => {
          const yes = round.pickCounts.reduce((sum, c, p) => sum + (bit(p, i) ? c : 0), 0);
          const pct = round.tickets ? Math.round((100 * yes) / round.tickets) : null;
          return (
            <li key={i} className={`leg ${picks[i] !== null ? "done" : ""}`}>
              <div className="leg-main">
                <div className="leg-q" id={`leg-${i}`}>
                  {leg.label}?
                  <button className="hint" aria-expanded={help === i} aria-controls={`help-${i}`} onClick={() => setHelp(help === i ? null : i)}>
                    <span className="visually-hidden">What counts as yes</span>?
                  </button>
                </div>
                {pct !== null && (
                  <div className="lean">
                    <span className="lean-bar" style={{ "--yes-share": `${pct}%` }} aria-hidden="true" />
                    {pct}% of {round.tickets} say yes
                  </div>
                )}
                {help === i && (
                  <p className="help" id={`help-${i}`}>
                    {legHelp(leg)}
                  </p>
                )}
              </div>
              <div className="yn" role="group" aria-labelledby={`leg-${i}`}>
                {[true, false].map((v) => (
                  <button key={String(v)} className={`yn-btn ${v ? "y" : "n"} ${picks[i] === v ? "on" : ""}`} aria-pressed={picks[i] === v} disabled={busy} onClick={() => set(i, v)}>
                    {picks[i] === v && <span aria-hidden="true">✓ </span>}
                    {v ? "Yes" : "No"}
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ol>
      <div className="buy">
        <div className="buy-line">
          {ready ? <Picks picks={mask} labels={s.pool.legs.map((l) => l.label)} /> : <span className="muted">Your ticket shows here</span>}
          {ready && <span className="muted small">{already ? `${already} already on this` : "Nobody has this one yet"}</span>}
        </div>
        <button className="primary" disabled={!ready || busy || owned || broke} onClick={() => onBuy({ roundId: round.id, picks: mask })}>
          {busy && <span className="spinner" aria-hidden="true" />}
          {label}
        </button>
        <p className="fine">All 5 right splits the pot. Nobody hits? The whole pot rolls into the next round. Fees are on us.</p>
      </div>
    </section>
  );
}

function Tail({ s, me, onBuy, step, shared, onShare }) {
  const round = s.taking[0];
  const busy = step !== null;
  const broke = (me?.usdc ?? 0) < s.pool.stake;
  const labels = s.pool.legs.map((l) => l.label);
  const tailsOf = (owner, picks) => s.tickets.filter((x) => x.poster === owner && x.picks === picks).length;
  const originals = s.tickets
    .filter((t) => !t.poster && t.owner !== me?.address)
    .filter((t, i, all) => all.findIndex((x) => x.owner === t.owner && x.picks === t.picks) === i)
    .map((t) => ({ ...t, tails: tailsOf(t.owner, t.picks) }))
    .sort((a, b) => b.tails - a.tails)
    .slice(0, 20);

  const tailButton = (owner, picks) => {
    const have = round && holds(s, me?.address, round.id, picks);
    return (
      <button className="secondary" disabled={!round || busy || have || broke} onClick={() => onBuy({ roundId: round.id, picks, poster: owner })}>
        {have ? "On it" : broke ? "Need play-USDC" : `Tail · ${usdc(s.pool.stake)}`}
      </button>
    );
  };

  return (
    <section aria-labelledby="tail-h">
      <h2 id="tail-h" className="section-title">
        Tail a ticket
      </h2>
      <p className="fine">One tap copies someone's five calls into round #{round?.id ?? "…"}. If your copy wins, they get {s.pool.posterCutBps / 100}% of your share for the call.</p>

      {shared && (
        <div className="shared">
          <div className="board-label">Shared with you</div>
          <div className="tail">
            <div>
              <div className="tail-who num">{shared.owner === me?.address ? "Your ticket" : short(shared.owner)}</div>
              <Picks picks={shared.picks} labels={labels} />
            </div>
            {shared.owner === me?.address ? (
              <button className="ghost" onClick={() => onShare({ picks: shared.picks })}>
                Share again
              </button>
            ) : (
              tailButton(shared.owner, shared.picks)
            )}
          </div>
        </div>
      )}

      {originals.length === 0 ? (
        <p className="empty">No one else's tickets to tail yet. Buy one and share it, and friends can tail you.</p>
      ) : (
        <ul className="tails">
          {originals.map((t) => (
            <li key={t.address} className="tail">
              <div>
                <div className="tail-who num">
                  {short(t.owner)} <span className="muted">· round #{t.roundId}</span>
                </div>
                <Picks picks={t.picks} small labels={labels} />
                <div className="muted small">{t.tails ? `${t.tails} tailing` : "No tails yet"}</div>
              </div>
              {tailButton(t.owner, t.picks)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Live({ s, me, now, history }) {
  const r = s.running;
  const labels = s.pool.legs.map((l) => l.label);
  const mine = r ? s.tickets.filter((t) => t.roundId === r.id && t.owner === me?.address) : [];
  const move = (i) => {
    const st = r?.start?.[i]?.price;
    const cur = s.prices[FEEDS[i]]?.price;
    return st && cur ? ((cur - st) / st) * 100 : null;
  };
  const myIn = (roundId) => history.filter((h) => h.roundId === roundId && h.pool === s.pool.address);

  return (
    <section>
      {r ? (
        <>
          <div className="section-head">
            <h2 className="section-title">Round #{r.id} is running</h2>
            <span className="muted num">ends in {mmss(r.end - now)}</span>
          </div>
          {r.liveMask == null ? (
            <p className="empty">Waiting for the start prices from Pyth. This can take up to {Math.round(s.pool.priceWindowSecs / 60)} minutes after the lock.</p>
          ) : (
            <>
              <div className="prices">
                {FEEDS.map((k, i) => (
                  <div key={k} className="price">
                    <span className="muted small">{k} now</span>
                    <b className="num">${s.prices[k].price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b>
                    <span className={`num small ${move(i) >= 0 ? "up" : "down"}`}>
                      {move(i) >= 0 ? "▲ +" : "▼ "}
                      {move(i).toFixed(3)}% since lock
                    </span>
                  </div>
                ))}
              </div>
              <ol className="legs live">
                {s.pool.legs.map((leg, i) => (
                  <li key={i} className="leg">
                    <div className="leg-q">{leg.label}?</div>
                    <span className={`now ${bit(r.liveMask, i) ? "y" : "n"}`}>{bit(r.liveMask, i) ? "Yes so far" : "No so far"}</span>
                  </li>
                ))}
              </ol>
              {mine.length > 0 && (
                <div className="mine">
                  <div className="board-label">Your tickets in this round</div>
                  {mine.map((t) => {
                    const sc = score(t.picks, r.liveMask);
                    return (
                      <div key={t.address} className="mine-row">
                        <Picks picks={t.picks} result={r.liveMask} small labels={labels} />
                        <b className={`num ${sc === 5 ? "hit" : ""}`}>{sc}/5 right now</b>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </>
      ) : (
        <p className="empty">No round is running yet. The first one starts when tickets close.</p>
      )}

      <h2 className="section-title">Results</h2>
      {s.recent.length === 0 && <p className="empty">No finished rounds yet. The first result lands about 15 minutes after the first lock.</p>}
      <ul className="results">
        {s.recent.map((x) => {
          const my = myIn(x.id).map((h) => outcome(h, s));
          const won = my.filter((o) => o.kind === "won").reduce((a, o) => a + o.back, 0);
          return (
            <li key={x.id} className="result">
              <div className="result-top">
                <b className="num">#{x.id}</b>
                {x.state === 2 ? <span className="pill">Voided · stakes refunded</span> : <Picks picks={x.result} small labels={labels} />}
              </div>
              <div className="small">
                {x.state === 2
                  ? "A price didn't arrive in time."
                  : x.winners > 0
                    ? `${x.winners} ${x.paidScore === 5 ? "perfect" : `best (${x.paidScore}/5)`} ticket${x.winners === 1 ? "" : "s"} split ${usdc(x.pot)}.`
                    : `No perfect ticket. ${usdc(x.pot)} rolled over.`}
              </div>
              {won > 0 && <div className="small hit">You won {usdc(won)}.</div>}
              {won === 0 && x.state === 1 && my.length > 0 && <div className="small muted">Your best: {Math.max(...my.map((o) => o.score ?? 0))}/5.</div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function You({ s, me, wallet, history, onFaucet, onReset, busy, feedback, onFeedback, canInstall, iosHint, onInstall }) {
  const [confirm, setConfirm] = useState(false);
  const [answer, setAnswer] = useState("");
  const [copied, setCopied] = useState(false);
  const outs = history.map((h) => ({ h, o: outcome(h, s) }));
  const counted = outs.filter(({ o }) => o.kind !== "old");
  const spent = counted.length * s.pool.stake;
  const back = counted.reduce((sum, { o }) => sum + (o.back ?? 0), 0);
  const unknown = outs.length - counted.length;
  const low = (me?.usdc ?? 0) < 25e6;
  const address = wallet.publicKey.toBase58();

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked */
    }
  }

  return (
    <section>
      <div className="wallet">
        <div className="board-label">Balance</div>
        <div className="big num">
          {usdc(me?.usdc ?? 0)} <span className="unit">play-USDC</span>
        </div>
        <div className="net">
          <div>
            <span className="muted small">Spent</span>
            <b className="num">{usdc(spent)}</b>
          </div>
          <div>
            <span className="muted small">Won back</span>
            <b className="num">{usdc(back)}</b>
          </div>
          <div>
            <span className="muted small">Net</span>
            <b className={`num ${back - spent >= 0 ? "up" : "down"}`}>
              {back - spent >= 0 ? "+" : "−"}
              {usdc(Math.abs(back - spent))}
            </b>
          </div>
        </div>
        {unknown > 0 && <p className="fine">{unknown} older ticket{unknown === 1 ? " is" : "s are"} not counted here.</p>}
        <button className="primary" disabled={busy || !low} onClick={onFaucet}>
          {low ? "Get 50 play-USDC" : "Top up when you're under 25"}
        </button>
      </div>

      {feedback && (
        <form
          className="ask"
          onSubmit={(e) => {
            e.preventDefault();
            onFeedback(answer);
          }}
        >
          <label htmlFor="ask">Would you play this with real money? Why or why not?</label>
          <textarea id="ask" rows={3} value={answer} onChange={(e) => setAnswer(e.target.value)} maxLength={1000} />
          <button className="secondary" disabled={!answer.trim() || busy}>
            Send answer
          </button>
        </form>
      )}

      <h2 className="section-title">Your tickets</h2>
      {history.length === 0 ? (
        <p className="empty">No tickets yet. Make your five calls on the Play tab.</p>
      ) : (
        <ul className="history">
          {outs
            .slice()
            .reverse()
            .slice(0, 30)
            .map(({ h, o }) => (
              <li key={h.sig ?? `${h.roundId}-${h.picks}`} className="hist">
                <span className="num muted">#{h.roundId}</span>
                <Picks picks={h.picks} result={o.round?.state === 1 ? o.round.result : undefined} small />
                <span className={`pill ${o.kind}`}>
                  {{
                    in: "In",
                    live: o.score == null ? "Live" : `Live ${o.score}/5`,
                    won: `Won ${usdc(o.back ?? 0)}`,
                    lost: `${o.score}/5`,
                    refund: "Refunded",
                    old: "Done",
                  }[o.kind]}
                </span>
              </li>
            ))}
        </ul>
      )}

      <h2 className="section-title">Wallet</h2>
      <div className="addr">
        <span className="mono">{address}</span>
        <button className="ghost small-btn" onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <p className="fine">
        A throwaway devnet wallet kept in this browser. Play money only, and Potshot pays the network fees. Clearing your browser data loses it.{" "}
        <a href={explorer(address)}>View on explorer</a>
      </p>
      {confirm ? (
        <div className="confirm" role="group" aria-label="Confirm new wallet">
          <span>Start over with a new wallet? This one and its tickets stay behind.</span>
          <div className="stack-row">
            <button className="secondary" onClick={() => (setConfirm(false), onReset())}>
              Yes, new wallet
            </button>
            <button className="ghost" onClick={() => setConfirm(false)}>
              Keep this one
            </button>
          </div>
        </div>
      ) : (
        <button className="ghost" onClick={() => setConfirm(true)}>
          New wallet
        </button>
      )}
      {(canInstall || iosHint) && (
        <>
          <h2 className="section-title">Put it on your phone</h2>
          {canInstall ? (
            <button className="secondary" onClick={onInstall}>
              Install Potshot
            </button>
          ) : (
            <p className="fine">In Safari, tap Share, then Add to Home Screen. Potshot opens full screen like an app.</p>
          )}
        </>
      )}
      <p className="fine about">
        <a href="../">What is Potshot?</a> · <a href="https://github.com/themrbads/potshot">Code</a>
      </p>
    </section>
  );
}

/** The peak moment: a round you played settles, and its calls flip one by one. */
function Reveal({ round, s, entries, onClose }) {
  const close = useRef(null);
  useEffect(() => close.current?.focus(), []);
  const labels = s.pool.legs.map((l) => l.label);
  const outs = entries.map((h) => outcome(h, s));
  const won = outs.filter((o) => o.kind === "won").reduce((a, o) => a + o.back, 0);
  const best = Math.max(...outs.map((o) => o.score ?? 0));
  return (
    <div className="sheet-wrap" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="reveal-h">
        <div className="board-label">Round #{round.id} is in</div>
        <h2 id="reveal-h">{round.state === 2 ? "Voided. Your stake is back." : won > 0 ? `You won ${usdc(won)}!` : `Your best: ${best}/5`}</h2>
        {round.state === 1 && (
          <ol className="reveal">
            {labels.map((l, i) => (
              <li key={i} style={{ animationDelay: `${i * 140}ms` }}>
                <span>{l}?</span>
                <b className={bit(round.result, i) ? "y" : "n"}>{bit(round.result, i) ? "Yes" : "No"}</b>
              </li>
            ))}
          </ol>
        )}
        <p className="muted">
          {round.state === 2
            ? "A price didn't arrive in time, so every ticket got its 5 back."
            : round.winners > 0
              ? `${round.winners} ticket${round.winners === 1 ? "" : "s"} split ${usdc(round.pot)}.`
              : `Nobody got all five, so ${usdc(round.pot)} rolled into the next pot.`}
        </p>
        <button ref={close} className="primary" onClick={onClose}>
          {won > 0 ? "Nice" : "Next round"}
        </button>
      </div>
    </div>
  );
}

// ---------- app ----------
// True on laptop and desktop widths, where the app spreads into columns.
function useWide() {
  const q = "(min-width: 1024px)";
  const [wide, setWide] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q);
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

// The browser's own install offer (Chrome, Edge, Android). iPhone Safari has none, so we explain instead.
function useInstall() {
  const [offer, setOffer] = useState(null);
  const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  useEffect(() => {
    const keep = (e) => {
      e.preventDefault();
      setOffer(e);
    };
    const done = () => setOffer(null);
    addEventListener("beforeinstallprompt", keep);
    addEventListener("appinstalled", done);
    return () => {
      removeEventListener("beforeinstallprompt", keep);
      removeEventListener("appinstalled", done);
    };
  }, []);
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  async function install() {
    if (!offer) return;
    offer.prompt();
    await offer.userChoice;
    setOffer(null);
  }
  return { canInstall: !!offer && !installed, iosHint: ios && !installed, install };
}

export default function App() {
  const [wallet, setWallet] = useState(loadWallet);
  const owner = wallet.publicKey.toBase58();
  const [s, setS] = useState(null);
  const [err, setErr] = useState(null);
  const [tab, setTab] = useState(() => (new URLSearchParams(location.search).get("tail") ? "Tail" : "Play"));
  const [toast, setToast] = useState(null);
  const [step, setStep] = useState(null);
  const [busy, setBusy] = useState(false);
  const [funding, setFunding] = useState(null);
  const [lastBuy, setLastBuy] = useState(null);
  const [history, setHistory] = useState(() => readJson(`potshot.history.${owner}`, []));
  const [seen, setSeen] = useState(() => readJson(`potshot.seen.${owner}`, []));
  const [asked, setAsked] = useState(() => readJson(`potshot.asked.${owner}`, false));
  const offset = useRef(0);
  const now = useNow(offset.current);
  const wide = useWide();
  const { canInstall, iosHint, install } = useInstall();

  const shared = useMemo(() => {
    const raw = new URLSearchParams(location.search).get("tail");
    const m = raw && /^([1-9A-HJ-NP-Za-km-z]{32,44})-(\d{1,2})$/.exec(raw);
    return m && Number(m[2]) < 32 ? { owner: m[1], picks: Number(m[2]) } : null;
  }, []);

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
    setHistory(readJson(`potshot.history.${owner}`, []));
    setSeen(readJson(`potshot.seen.${owner}`, []));
    setAsked(readJson(`potshot.asked.${owner}`, false));
    refresh();
    const id = setInterval(refresh, 4000);
    return () => clearInterval(id);
  }, [owner]);

  const me = useMemo(() => (s?.me ? { ...s.me, address: owner } : null), [s, owner]);

  function say(text, kind = "ok") {
    setToast({ text, kind, id: Date.now() });
  }
  useEffect(() => {
    if (!toast || toast.kind === "bad") return;
    const id = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(id);
  }, [toast]);

  // First visit: fund the new wallet without asking, so the first ticket is one screen away.
  useEffect(() => {
    if (!me || me.hasTokenAccount || funding) return;
    const key = `potshot.funded.${owner}`;
    if (readJson(key, false)) return;
    writeJson(key, true);
    setFunding("working");
    faucet(owner)
      .then(() => {
        setFunding("done");
        refresh();
        setTimeout(refresh, 1500);
        say("Your wallet is ready with 50 play-USDC.");
      })
      .catch((e) => setFunding(`failed: ${e.message}`));
  }, [me, owner, funding]);

  async function onFaucet() {
    setBusy(true);
    try {
      await faucet(owner);
      setFunding("done");
      say("50 play-USDC on the way.");
      setTimeout(refresh, 1500);
    } catch (e) {
      say(e.message, "bad");
    } finally {
      setBusy(false);
    }
  }

  async function onBuy(args) {
    try {
      const sig = await buyTicket(wallet, { programId: s.programId, ...args }, setStep);
      const entry = { pool: s.pool.address, ...args, sig, at: Date.now() };
      const next = [...history, entry];
      setHistory(next);
      writeJson(`potshot.history.${owner}`, next);
      setLastBuy(entry);
      if (args.poster) say("Tailed. If you both hit, they get 5% of your share.");
      setTab("Play");
      setTimeout(refresh, 1200);
    } catch (e) {
      say(e.message.includes("RoundLocked") ? "That round just locked. Your picks are kept for the next one." : e.message, "bad");
    } finally {
      setStep(null);
    }
  }

  async function onShare(t) {
    const url = `${location.origin}${location.pathname}?tail=${owner}-${t.picks}`;
    try {
      if (navigator.share) await navigator.share({ title: "Tail my Potshot ticket", text: "Five calls, one pot. Tail my ticket:", url });
      else {
        await navigator.clipboard.writeText(url);
        say("Link copied. Anyone who opens it can tail your ticket.");
      }
    } catch {
      /* share sheet dismissed */
    }
  }

  async function onFeedback(answer) {
    setBusy(true);
    try {
      await sendFeedback(owner, history.length, answer);
      setAsked(true);
      writeJson(`potshot.asked.${owner}`, true);
      say("Thanks, that helps a lot.");
    } catch (e) {
      say(e.message, "bad");
    } finally {
      setBusy(false);
    }
  }

  // A round you played has a result you haven't seen yet: show the reveal.
  const reveal = useMemo(() => {
    if (!s) return null;
    const mine = history.filter((h) => h.pool === s.pool.address);
    const r = s.recent.find((x) => !seen.includes(`${s.pool.address}:${x.id}`) && mine.some((h) => h.roundId === x.id));
    return r ? { round: r, entries: mine.filter((h) => h.roundId === r.id) } : null;
  }, [s, history, seen]);
  function closeReveal() {
    const next = [...seen, `${s.pool.address}:${reveal.round.id}`].slice(-50);
    setSeen(next);
    writeJson(`potshot.seen.${owner}`, next);
  }

  const settledRounds = s
    ? new Set(history.filter((h) => ["won", "lost", "refund"].includes(outcome(h, s).kind)).map((h) => h.roundId)).size
    : 0;
  const wantFeedback = !asked && settledRounds >= 3;

  return (
    <div className="app">
      <header className="top">
        <a className="brand" href="../" aria-label="Potshot, about">
          <svg className="mark" viewBox="0 0 32 32" aria-hidden="true">
            <circle cx="16" cy="16" r="12" fill="none" stroke="currentColor" strokeWidth="3.5" />
            <circle cx="16" cy="16" r="4.5" fill="currentColor" />
          </svg>
          Potshot<span className="badge">devnet</span>
        </a>
        <nav className="tabs" aria-label="Main">
          {TABS.map((t) => (
            <button key={t} className={t === tab ? "on" : ""} aria-current={t === tab ? "page" : undefined} onClick={() => setTab(t)}>
              <Icon name={t} />
              {t}
            </button>
          ))}
        </nav>
        {canInstall && (
          <button className="install" onClick={install}>
            Install app
          </button>
        )}
        <button className="balance" onClick={() => setTab("You")} aria-label={`Balance ${usdc(me?.usdc ?? 0)} play-USDC`}>
          <span className="num">{usdc(me?.usdc ?? 0)}</span> <span className="unit">play-USDC</span>
        </button>
      </header>

      {!s && !err && (
        <div className="skeleton" aria-label="Loading">
          <div className="sk sk-board" />
          <div className="sk sk-row" />
          <div className="sk sk-row" />
          <div className="sk sk-row" />
        </div>
      )}
      {err && !s && (
        <div className="empty bad" role="alert">
          <p>Can't reach the Potshot round server right now.</p>
          <button className="ghost" onClick={refresh}>
            Try again
          </button>
        </div>
      )}

      {s && (
        <main className={wide ? "split" : ""}>
          {(wide || tab !== "You") && (
            <aside className="rail" aria-label="This round">
              <PotBoard s={s} now={now} />
              {wide && tab !== "Live" && <Live s={s} me={me} now={now} history={history} />}
            </aside>
          )}
          <div className="pane">
          {funding === "working" && <p className="note">Setting up your wallet with 50 play-USDC…</p>}
          {funding?.startsWith("failed") && (
            <div className="note bad">
              Couldn't fund your wallet ({funding.slice(8)}).{" "}
              <button className="link" onClick={onFaucet} disabled={busy}>
                Try again
              </button>
            </div>
          )}
          {tab === "Play" && <Play s={s} me={me} now={now} onBuy={onBuy} step={step} lastBuy={lastBuy} onShare={onShare} onAnother={() => setLastBuy(null)} funding={funding} />}
          {tab === "Tail" && <Tail s={s} me={me} onBuy={onBuy} step={step} shared={shared} onShare={onShare} />}
          {tab === "Live" && <Live s={s} me={me} now={now} history={history} />}
          {tab === "You" && (
            <You
              s={s}
              me={me}
              wallet={wallet}
              history={history}
              onFaucet={onFaucet}
              onReset={() => setWallet(resetWallet())}
              busy={busy}
              feedback={wantFeedback}
              onFeedback={onFeedback}
              canInstall={canInstall}
              iosHint={iosHint}
              onInstall={install}
            />
          )}
          </div>
        </main>
      )}

      {s && reveal && <Reveal round={reveal.round} s={s} entries={reveal.entries} onClose={closeReveal} />}

      <div className="toast-slot" role="status" aria-live="polite">
        {toast && (
          <div key={toast.id} className={`toast ${toast.kind}`}>
            <span>{toast.text}</span>
            {toast.kind === "bad" && (
              <button className="link" onClick={() => setToast(null)}>
                Dismiss
              </button>
            )}
          </div>
        )}
      </div>

    </div>
  );
}
