import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { loadWallet, resetWallet, faucet, buyTicket, sendFeedback } from "./chain.js";
import { getState, usdc, short, mmss, explorer } from "./api.js";
import { renderRoll } from "./roll.js";
import { setVault } from "./vault.js";
import * as feel from "./feel.js";
import * as theme from "./theme.js";
import { useDevice } from "./device.js";

const TABS = ["Play", "Tail", "Live", "You"];
const TAB_LABEL = { Play: "Vault", Tail: "Tail", Live: "Live", You: "You" };
const FEEDS = ["SOL", "BTC"];
const FIVE = [0, 1, 2, 3, 4];
const EMPTY = [null, null, null, null, null];
const bit = (mask, i) => (mask >> i) & 1;
const score = (picks, mask) => FIVE.filter((i) => bit(picks, i) === bit(mask, i)).length;
// A ticket that is confirmed on chain shows at once, even though the round server can lag:
// its reads aren't one snapshot, so the balance, the ticket list and the round's counts can
// each catch up at a different moment. `expect` records where each number must have got to;
// we show whichever is further along, server or expectation, until the server has it all.
function expectAfterBuy(s, owner, { sig, roundId, picks, poster }) {
  const r = s.taking.find((x) => x.id === roundId);
  return {
    sig,
    owner,
    roundId,
    picks,
    poster: poster ?? null,
    at: Date.now(),
    tickets: (r?.tickets ?? 0) + 1,
    stakes: (r?.stakes ?? 0) + s.pool.stake,
    pickCount: (r?.pickCounts[picks] ?? 0) + 1,
    usdc: s.me ? s.me.usdc - s.pool.stake : null,
  };
}
const caughtUp = (st, e) => {
  const r = st.taking.find((x) => x.id === e.roundId);
  return (!r || r.tickets >= e.tickets) && (e.usdc == null || !st.me || st.me.usdc <= e.usdc) && holds(st, e.owner, e.roundId, e.picks);
};
function withExpected(st, expected) {
  return expected.reduce((acc, e) => {
    const taking = acc.taking.map((r) =>
      r.id !== e.roundId
        ? r
        : {
            ...r,
            tickets: Math.max(r.tickets, e.tickets),
            stakes: Math.max(r.stakes, e.stakes),
            pickCounts: r.pickCounts.map((c, i) => (i === e.picks ? Math.max(c, e.pickCount) : c)),
          },
    );
    const tickets = holds(acc, e.owner, e.roundId, e.picks)
      ? acc.tickets
      : [...acc.tickets, { address: e.sig, roundId: e.roundId, owner: e.owner, picks: e.picks, poster: e.poster }];
    const me = acc.me && e.usdc != null ? { ...acc.me, usdc: Math.min(acc.me.usdc, e.usdc) } : acc.me;
    return { ...acc, taking, tickets, me };
  }, st);
}
const holds = (s, owner, roundId, picks) => s.tickets.some((t) => t.roundId === roundId && t.owner === owner && t.picks === picks);
const toMask = (picks) => picks.reduce((m, p, i) => (p ? m | (1 << i) : m), 0);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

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
    return {
      kind: "live",
      score: s.running.liveMask == null ? null : score(entry.picks, s.running.liveMask),
    };
  const r = s.recent.find((x) => x.id === entry.roundId);
  if (!r) return { kind: "old" };
  if (r.state === 2) return { kind: "refund", back: s.pool.stake, round: r };
  const sc = score(entry.picks, r.result);
  if (r.winners > 0 && sc === r.paidScore) {
    const cut = entry.poster ? Math.floor((r.share * s.pool.posterCutBps) / 10_000) : 0;
    return { kind: "won", back: r.share - cut, cut, score: sc, round: r };
  }
  return { kind: "lost", back: 0, score: sc, round: r };
}

function legHelp(leg) {
  const a = FEEDS[leg.a];
  if (leg.kind === 0) return `Yes if ${a} is higher when the vault opens than at the lock.`;
  if (leg.kind === 1) return `Yes if ${a}'s percent change from lock to open is bigger than ${FEEDS[leg.b]}'s.`;
  if (leg.kind === 2) return `Yes if ${a} moves more than ${(leg.bps / 100).toFixed(2)}% between lock and open, up or down.`;
  return "Settled by the resolver from the posted source.";
}

/** How a settled vault ended, for cards and the reveal. */
function vaultEnd(r) {
  if (r.state === 2) return { kind: "voided", tag: "Voided" };
  if (r.winners === 0) return { kind: "held", tag: "Held" };
  return {
    kind: "cracked",
    tag: r.paidScore === 5 ? "Cracked" : `Valve paid ${r.paidScore}/5`,
  };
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

/** The vault door. Lamps: "" unset, "y", "n", "hit", "miss". */
function Vault({ lamps = [], progress = null, spin = false, className = "" }) {
  const ref = useRef(null);
  const key = lamps.join(",");
  useEffect(() => {
    setVault(ref.current, { lamps, progress, spin });
  }, [key, progress, spin]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={ref} className={`vault ${className}`} aria-hidden="true" />;
}

/** The theme preference ("system", "light" or "dark") and the theme showing now. */
function useTheme() {
  const pref = useSyncExternalStore(theme.subscribe, theme.getPref);
  const shown = useSyncExternalStore(theme.subscribe, theme.getTheme);
  return { pref, shown };
}

function Icon({ name, className = "" }) {
  const paths = {
    Play: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z M12 3v3.5",
    Tail: "M8 4h9a3 3 0 0 1 3 3v9 M4 8h10a2 2 0 0 1 2 2v10H6a2 2 0 0 1-2-2z",
    Live: "M3 17l5-6 4 3 6-8 3 3",
    You: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21a8 8 0 0 1 16 0",
    SoundOn: "M4 9v6h4l5 4V5L8 9z M16 9a4 4 0 0 1 0 6 M18.5 6.5a7.5 7.5 0 0 1 0 11",
    SoundOff: "M4 9v6h4l5 4V5L8 9z M16.5 9.5l5 5 M21.5 9.5l-5 5",
    Sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2.5v2 M12 19.5v2 M4.6 4.6l1.4 1.4 M18 18l1.4 1.4 M2.5 12h2 M19.5 12h2 M4.6 19.4L6 18 M18 6l1.4-1.4",
    Moon: "M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z",
  };
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" className={`icon ${className}`}>
      <path d={paths[name]} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** A finished combination as five lock pins. With `result`, wrong pins show hollow and struck. */
function Pins({ picks, result, small, labels }) {
  return (
    <span
      className={`pins ${small ? "small" : ""}`}
      role="img"
      aria-label={FIVE.map((i) => {
        const wrong = result != null && bit(picks, i) !== bit(result, i);
        return `${labels?.[i] ?? `tumbler ${i + 1}`}: ${bit(picks, i) ? "yes" : "no"}${wrong ? ", wrong" : ""}`;
      }).join("; ")}
    >
      {FIVE.map((i) => {
        const yes = bit(picks, i);
        const wrong = result != null && yes !== bit(result, i);
        return (
          <span key={i} className={`pin ${wrong ? "miss" : yes ? "y" : "n"}`}>
            {yes ? "Y" : "N"}
          </span>
        );
      })}
    </span>
  );
}

/** A combination still being set: empty slots for tumblers not picked yet. */
function DraftPins({ picks }) {
  return (
    <span className="pins" aria-hidden="true">
      {picks.map((p, i) => (
        <span key={`${i}-${p}`} className={`pin ${p === null ? "" : `set ${p ? "y" : "n"}`}`}>
          {p === null ? "" : p ? "Y" : "N"}
        </span>
      ))}
    </span>
  );
}

function VaultBoard({ s, now, draft }) {
  const next = s.taking[0];
  const pot = s.pool.carry + (next?.stakes ?? 0);
  const left = next ? next.lock - now : 0;
  const progress = next ? Math.min(1, Math.max(0, 1 - left / (2 * s.pool.roundSecs))) : null;
  const held = s.pool.roundsWithoutWin;

  // The pot grew between polls: float a "+5" off the nameplate.
  const prev = useRef(pot);
  const [bump, setBump] = useState(null);
  useEffect(() => {
    if (pot > prev.current) setBump({ v: pot - prev.current, id: Date.now() });
    prev.current = pot;
  }, [pot]);
  useEffect(() => {
    if (!bump) return;
    const id = setTimeout(() => setBump(null), 2400);
    return () => clearTimeout(id);
  }, [bump]);

  return (
    <section className="vboard" aria-label="The open vault">
      <div className="vb-top">
        <span className="live-dot" aria-hidden="true" />
        <span>{next ? `Vault #${next.id}` : "Next vault"}</span>
        <span className={`vb-close ${next && left < 60 ? "urgent" : ""}`}>
          {next ? (
            <>
              locks in <b className="num">{mmss(left)}</b>
            </>
          ) : (
            "opening soon"
          )}
        </span>
      </div>
      <div className="vb-door">
        <Vault lamps={draft ? draft.map((p) => (p === null ? "" : p ? "y" : "n")) : []} progress={progress} spin={!next} className={next ? "" : "waiting"} />
        <div className="plate">
          <span className="plate-label">In the vault</span>
          <Roll value={usdc(pot)} className="pot-num" />
          <span className="plate-unit">play-USDC</span>
          {bump && (
            <span key={bump.id} className="bump num" aria-hidden="true">
              +{usdc(bump.v)}
            </span>
          )}
        </div>
      </div>
      <div className="vb-meta">
        <div>
          <span>Held</span>
          <span className="pips" role="img" aria-label={`Held ${held} times in a row; the safety valve pays after ${s.pool.valveRounds}`}>
            {Array.from({ length: s.pool.valveRounds }, (_, i) => (
              <i key={i} className={i < held ? "on" : ""} />
            ))}
          </span>
        </div>
        <div>
          <span>Tickets in</span>
          <b className="num">{next?.tickets ?? 0}</b>
        </div>
      </div>
      <p className="vb-sub">
        {s.pool.carry > 0
          ? `${usdc(s.pool.carry)} carried over after ${plural(held, "held vault")}.`
          : next?.tickets
            ? `${plural(next.tickets, "ticket")} in so far.`
            : "Fresh vault. Be the first combination in."}
      </p>
    </section>
  );
}

const STEPS = [
  ["preparing", "Preparing your ticket"],
  ["signing", "Signing"],
  ["sending", "Sending to Solana"],
];
function BuyTrack({ step }) {
  const at = STEPS.findIndex(([k]) => k === step);
  return (
    <div className="track" role="status" aria-live="polite">
      <div className="track-bar" aria-hidden="true">
        {STEPS.map(([k], j) => (
          <i key={k} className={j < at ? "done" : j === at ? "now" : ""} />
        ))}
      </div>
      <span>{STEPS[at]?.[1] ?? "Working"}…</span>
    </div>
  );
}

/** All 32 combinations for the open vault, shaded by how many tickets hold each. */
function Crowd({ round, mine }) {
  const counts = Array.from({ length: 32 }, (_, m) => round.pickCounts[m] ?? 0);
  const max = Math.max(1, ...counts);
  const used = counts.filter(Boolean).length;
  return (
    <figure className="crowd">
      <div className="crowd-grid" role="img" aria-label={`${plural(round.tickets, "ticket")} spread over ${used} of 32 combinations`}>
        {counts.map((c, m) => (
          <span key={m} className={`${m === mine ? "is-mine" : ""} ${c ? "has" : ""}`} style={{ "--heat": c / max }} title={`${plural(c, "ticket")}`}>
            {FIVE.map((i) => (
              <i key={i} className={bit(m, i) ? "u" : "d"} />
            ))}
            {c > 0 && <b className="num">{c}</b>}
          </span>
        ))}
      </div>
      <figcaption>
        {round.tickets
          ? `${plural(round.tickets, "ticket")} on ${used} of 32 combinations in vault #${round.id}. Notches show each combination's calls, up for yes.`
          : `No tickets in vault #${round.id} yet. Each cell is one of the 32 combinations.`}
        {mine != null && " Yours is outlined."}
      </figcaption>
    </figure>
  );
}

// ---------- tabs ----------
function Play({ s, me, now, onBuy, step, lastBuy, onShare, onAnother, funding, onFaucet, busy, firstVisit, draft, setDraft, input }) {
  const round = s.taking[0];
  const [help, setHelp] = useState(null);
  const picks = draft;
  // Keyboard: Y or N sets the next tumbler, Backspace clears the last one, Enter locks it in.
  // The handler is refreshed every render, so it always sees the current picks.
  const keys = useRef(null);
  keys.current = null;
  useEffect(() => {
    const on = (e) => keys.current?.(e);
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, []);

  if (!round)
    return (
      <section className="waiting-box">
        <Vault spin className="waiting" />
        <p>The next vault opens in a moment.</p>
      </section>
    );

  const labels = s.pool.legs.map((l) => l.label);
  if (lastBuy && lastBuy.roundId === round.id)
    return (
      <section className="stamp" aria-live="polite">
        <div className="stamp-seal" aria-hidden="true">
          <Vault lamps={FIVE.map((i) => (bit(lastBuy.picks, i) ? "y" : "n"))} />
        </div>
        <p className="kicker">Vault #{lastBuy.roundId}</p>
        <h2>Combination locked in</h2>
        <Pins picks={lastBuy.picks} labels={labels} />
        <p className="muted">
          The vault just got {usdc(s.pool.stake)} heavier. It locks in {mmss(round.lock - now)}, then you can watch your tumblers on the Live tab.
        </p>
        <div className="stack">
          <button className="btn btn-primary" onClick={() => onShare(lastBuy)}>
            Share so friends can tail it
          </button>
          <button className="btn btn-ghost" onClick={onAnother}>
            Set another combination
          </button>
        </div>
      </section>
    );

  const picked = picks.filter((p) => p !== null).length;
  const ready = picked === 5;
  const mask = toMask(picks);
  const owned = ready && holds(s, me?.address, round.id, mask);
  const broke = !!me && me.usdc < s.pool.stake;
  const buying = step !== null;
  const already = ready ? (round.pickCounts[mask] ?? 0) : 0;
  const nextUp = picks.findIndex((p) => p === null);
  const set = (i, v) => {
    if (picks[i] === v) return; // pressing the chosen key again keeps the pick
    feel.tick(v);
    setDraft(picks.map((p, j) => (j === i ? v : p)));
  };
  // "done" means the faucet sent it but the balance hasn't shown up yet: don't offer it twice.
  const funds = funding === "working" || funding === "done" || busy;
  const canBuy = ready && !owned && !buying && !broke;
  keys.current = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.("input, textarea, select")) return;
    const k = e.key.toLowerCase();
    if ((k === "y" || k === "n") && nextUp >= 0 && !buying) {
      e.preventDefault();
      set(nextUp, k === "y");
    } else if (k === "backspace" && picked > 0 && !buying) {
      e.preventDefault();
      const last = picks.findLastIndex((p) => p !== null);
      setDraft(picks.map((p, j) => (j === last ? null : p)));
    } else if (k === "enter" && canBuy && !e.target.closest?.("button, a")) {
      e.preventDefault();
      onBuy({ roundId: round.id, picks: mask });
    }
  };

  return (
    <section aria-labelledby="play-h" className="play">
      <div className="section-head">
        <h2 id="play-h">Set your five tumblers</h2>
        <span className="count num" aria-live="polite">
          {picked}/5
        </span>
      </div>
      {firstVisit && <p className="coach">Each tumbler is a yes-or-no call on where prices end up. Set all five right and you split the vault.</p>}
      <ol className="tumblers">
        {s.pool.legs.map((leg, i) => {
          const yes = round.pickCounts.reduce((sum, c, p) => sum + (bit(p, i) ? c : 0), 0);
          const pct = round.tickets >= 3 ? Math.round((100 * yes) / round.tickets) : null;
          const p = picks[i];
          return (
            <li key={i} className={`tum ${p === null ? "" : p ? "is-y" : "is-n"} ${i === nextUp ? "next" : ""}`}>
              <span className={`dial ${p === null ? "" : p ? "y" : "n"}`} aria-hidden="true">
                <i />
              </span>
              <div className="tum-q">
                <div className="tum-title">
                  <span className="tum-n num" aria-hidden="true">
                    {i + 1}
                  </span>
                  <b id={`leg-${i}`}>{leg.label}?</b>
                  <button className="hint" aria-expanded={help === i} aria-controls={`help-${i}`} onClick={() => setHelp(help === i ? null : i)}>
                    <span className="visually-hidden">What counts as yes</span>?
                  </button>
                  {firstVisit && i === 0 && picks.every((x) => x === null) && <span className="start">Start here</span>}
                </div>
                {pct !== null && (
                  <div className="lean">
                    <span className="lean-bar" style={{ "--yes-share": `${pct}%` }} aria-hidden="true" />
                    <span>
                      {pct}% of {round.tickets} set yes
                    </span>
                  </div>
                )}
                {help === i && (
                  <p className="help" id={`help-${i}`}>
                    {legHelp(leg)}
                  </p>
                )}
              </div>
              <div className="keys" role="group" aria-labelledby={`leg-${i}`}>
                {[true, false].map((v) => (
                  <button key={String(v)} className={`key ${v ? "y" : "n"}`} aria-pressed={p === v} disabled={buying} onClick={() => set(i, v)}>
                    {v ? "Yes" : "No"}
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ol>

      <div className="dock">
        <div className="dock-row">
          <DraftPins picks={picks} />
          <span className="dock-info">
            {!ready
              ? `${5 - picked} to set`
              : owned
                ? "You already hold this one"
                : already
                  ? `${plural(already, "ticket")} already on it`
                  : "Nobody has this combination yet"}
          </span>
          {picked > 0 && !buying && (
            <button className="link" onClick={() => setDraft(EMPTY)}>
              Clear
            </button>
          )}
        </div>
        {buying ? (
          <BuyTrack step={step} />
        ) : broke ? (
          <button className="btn btn-primary wide" disabled={funds} onClick={onFaucet}>
            {funds ? "Adding your play-USDC…" : "Add 50 play-USDC, free"}
          </button>
        ) : (
          <button className="btn btn-primary wide" disabled={!ready || owned} onClick={() => onBuy({ roundId: round.id, picks: mask })}>
            {!ready ? `Set ${5 - picked} more` : owned ? "Already in this vault" : `Lock it in · ${usdc(s.pool.stake)} play-USDC`}
          </button>
        )}
        {input === "mouse" && (
          <p className="kbd-hint" aria-hidden="true">
            <kbd>Y</kbd> <kbd>N</kbd> set the next tumbler · <kbd>⌫</kbd> undo · <kbd>Enter</kbd> lock it in
          </p>
        )}
      </div>
      <p className="fine rules">All five right splits the vault. Nobody cracks it? Everything rolls into the next one. Fees are on us.</p>
    </section>
  );
}

function Tail({ s, me, onBuy, step, shared, onShare, draft }) {
  const round = s.taking[0];
  const buying = step !== null;
  const broke = !!me && me.usdc < s.pool.stake;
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
      <button
        className="btn btn-ghost btn-small"
        disabled={!round || buying || have || broke}
        onClick={() => onBuy({ roundId: round.id, picks, poster: owner })}
      >
        {have ? "On it" : broke ? "Need play-USDC" : `Tail · ${usdc(s.pool.stake)}`}
      </button>
    );
  };

  return (
    <section aria-labelledby="tail-h">
      <h2 id="tail-h" className="section-title">
        Tail a combination
      </h2>
      <p className="fine">
        One tap copies someone's five calls into vault #{round?.id ?? "…"}. If your copy cracks it, they get {s.pool.posterCutBps / 100}% of your share for the
        call.
      </p>

      {shared && (
        <div className="shared">
          <p className="kicker">Shared with you</p>
          <div className="tail">
            <div>
              <div className="tail-who num">{shared.owner === me?.address ? "Your combination" : short(shared.owner)}</div>
              <Pins picks={shared.picks} labels={labels} />
            </div>
            {shared.owner === me?.address ? (
              <button className="btn btn-ghost btn-small" onClick={() => onShare({ picks: shared.picks })}>
                Share again
              </button>
            ) : (
              tailButton(shared.owner, shared.picks)
            )}
          </div>
        </div>
      )}

      <h3 className="sub-title">Most tailed</h3>
      {originals.length === 0 ? (
        <p className="empty">No one else's combinations to tail yet. Lock one in and share it, and friends can tail you.</p>
      ) : (
        <ul className="tails">
          {originals.map((t, n) => (
            <li key={t.address} className="tail">
              <span className="rank num" aria-hidden="true">
                {n + 1}
              </span>
              <div>
                <div className="tail-who num">
                  {short(t.owner)} <span className="muted">· vault #{t.roundId}</span>
                </div>
                <Pins picks={t.picks} small labels={labels} />
                <div className="muted small">{t.tails ? `${t.tails} tailing` : "No tails yet"}</div>
              </div>
              {tailButton(t.owner, t.picks)}
            </li>
          ))}
        </ul>
      )}

      {round && (
        <>
          <h3 className="sub-title">Where the crowd is</h3>
          <Crowd round={round} mine={draft.every((p) => p !== null) ? toMask(draft) : null} />
        </>
      )}
    </section>
  );
}

function Live({ s, me, now, history, compact }) {
  const r = s.running;
  const labels = s.pool.legs.map((l) => l.label);
  const mine = r ? s.tickets.filter((t) => t.roundId === r.id && t.owner === me?.address) : [];
  const move = (i) => {
    const st = r?.start?.[i]?.price;
    const cur = s.prices[FEEDS[i]]?.price;
    return st && cur ? ((cur - st) / st) * 100 : null;
  };
  const myIn = (roundId) => history.filter((h) => h.roundId === roundId && h.pool === s.pool.address);
  const starting = r && r.liveMask == null;
  const settling = r && !starting && now >= r.end;
  const best = mine.length ? Math.max(...mine.map((t) => score(t.picks, r.liveMask ?? 0))) : null;

  return (
    <section className={`live${compact ? " compact" : ""}`}>
      {r ? (
        <>
          <div className="section-head">
            <h2 className="section-title">Vault #{r.id} is turning</h2>
            <span className="muted num">{settling ? "opening" : `opens in ${mmss(r.end - now)}`}</span>
          </div>
          {!compact && (
            <div className="live-door">
              <Vault
                lamps={starting ? [] : FIVE.map((i) => (bit(r.liveMask, i) ? "y" : "n"))}
                progress={Math.min(1, Math.max(0, (now - r.lock) / (r.end - r.lock)))}
                spin={!settling}
              />
              {best != null && !starting && (
                <div className="aligned">
                  <b className="num">{best}/5</b>
                  <span>aligned now</span>
                </div>
              )}
            </div>
          )}
          {starting ? (
            <div className="note">
              <p>
                The door is locked. Waiting for the Pyth start prices, which can take up to {Math.round(s.pool.priceWindowSecs / 60)} minutes after the lock.
              </p>
              <div className="thin-bar" aria-hidden="true">
                <i
                  style={{
                    width: `${Math.min(100, (100 * (now - r.lock)) / s.pool.priceWindowSecs)}%`,
                  }}
                />
              </div>
            </div>
          ) : (
            <>
              {settling && <p className="note">Time's up. Waiting for the closing prices to open the vault.</p>}
              <div className="prices">
                {FEEDS.map((k, i) => (
                  <div key={k} className="price">
                    <span className="muted small">{k} now</span>
                    <b className="num">
                      $
                      {s.prices[k].price.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </b>
                    <span className={`move ${move(i) >= 0 ? "up" : "down"}`}>
                      <span className="num">
                        {move(i) >= 0 ? "▲ +" : "▼ "}
                        {move(i).toFixed(3)}%
                      </span>{" "}
                      since lock
                    </span>
                  </div>
                ))}
              </div>
              <ol className="tumblers live-list">
                {s.pool.legs.map((leg, i) => {
                  const y = bit(r.liveMask, i);
                  return (
                    <li key={i} className={`tum ${y ? "is-y" : "is-n"}`}>
                      <span className={`dial ${y ? "y" : "n"}`} aria-hidden="true">
                        <i />
                      </span>
                      <div className="tum-q">
                        <b>{leg.label}?</b>
                      </div>
                      <span className={`now ${y ? "y" : "n"}`}>{y ? "Yes so far" : "No so far"}</span>
                    </li>
                  );
                })}
              </ol>
              {mine.length > 0 && (
                <div className="mine">
                  <p className="kicker">Your combinations</p>
                  {mine.map((t) => {
                    const sc = score(t.picks, r.liveMask);
                    return (
                      <div key={t.address} className="mine-row">
                        <Pins picks={t.picks} result={r.liveMask} small labels={labels} />
                        <b className={`num ${sc === 5 ? "hit" : ""}`}>{sc}/5 aligned</b>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </>
      ) : (
        <p className="empty">No vault is turning yet. The first one starts when tickets lock.</p>
      )}

      {!compact && (
        <>
          <h2 className="section-title">Past vaults</h2>
          {s.recent.length === 0 && <p className="empty">No vaults opened yet. The first result lands about 15 minutes after the first lock.</p>}
          <ul className="vcards">
            {s.recent.map((x) => {
              const my = myIn(x.id).map((h) => outcome(h, s));
              const won = my.filter((o) => o.kind === "won").reduce((a, o) => a + o.back, 0);
              const end = vaultEnd(x);
              return (
                <li key={x.id} className={`vcard ${end.kind}`}>
                  <div className="vcard-top">
                    <b className="num">#{x.id}</b>
                    <span className={`tag ${end.kind}`}>{end.tag}</span>
                    {x.state === 1 && <Pins picks={x.result} small labels={labels} />}
                  </div>
                  <p className="small">
                    {x.state === 2
                      ? "A price was late. Every stake went back."
                      : x.winners > 0
                        ? `${plural(x.winners, "ticket")} split ${usdc(x.pot)}.`
                        : `${usdc(x.pot)} rolled into the next vault.`}
                  </p>
                  {won > 0 && <p className="small hit">You won {usdc(won)}.</p>}
                  {won === 0 && x.state === 1 && my.length > 0 && <p className="small muted">Your best: {Math.max(...my.map((o) => o.score ?? 0))}/5.</p>}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

const THEMES = [
  ["light", "Light"],
  ["dark", "Dark"],
  ["system", "System"],
];

/** Light (the default), dark or the device's setting, as three radio buttons (arrow keys move between them). */
function Appearance() {
  const { pref } = useTheme();
  return (
    <div className="setting wrap-setting">
      <div>
        <b id="theme-label">Appearance</b>
        <p className="fine">System follows your phone or computer, day and night.</p>
      </div>
      <div className="seg" role="radiogroup" aria-labelledby="theme-label">
        {THEMES.map(([v, label]) => (
          <label key={v}>
            <input type="radio" name="theme" value={v} checked={pref === v} onChange={() => theme.setPref(v)} />
            <span>{label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

function You({ s, me, wallet, history, onFaucet, onReset, busy, feedback, onFeedback, canInstall, iosHint, onInstall, sound, onSound }) {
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
  const labels = s.pool.legs.map((l) => l.label);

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
    <section className="you">
      <div className="wallet">
        <p className="kicker">Balance</p>
        <div className="big">
          <Roll value={usdc(me?.usdc ?? 0)} className="big-num" /> <span className="unit">play-USDC</span>
        </div>
        <div className="net">
          <div>
            <span>Spent</span>
            <b className="num">{usdc(spent)}</b>
          </div>
          <div>
            <span>Won back</span>
            <b className="num">{usdc(back)}</b>
          </div>
          <div>
            <span>Net</span>
            <b className={`num ${back - spent >= 0 ? "up" : "down"}`}>
              {back - spent >= 0 ? "+" : "−"}
              {usdc(Math.abs(back - spent))}
            </b>
          </div>
        </div>
        {unknown > 0 && <p className="fine">{plural(unknown, "older ticket")} not counted here.</p>}
        {low ? (
          <button className="btn btn-primary wide" disabled={busy} onClick={onFaucet}>
            Add 50 play-USDC, free
          </button>
        ) : (
          <p className="fine">Free top-ups open when you're under 25.</p>
        )}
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
          <button className="btn btn-ghost" disabled={!answer.trim() || busy}>
            Send answer
          </button>
        </form>
      )}

      <h2 className="section-title">Your tickets</h2>
      {history.length === 0 ? (
        <p className="empty">No tickets yet. Set your five tumblers on the Vault tab.</p>
      ) : (
        <ul className="history">
          {outs
            .slice()
            .reverse()
            .slice(0, 30)
            .map(({ h, o }) => (
              <li key={h.sig ?? `${h.roundId}-${h.picks}`} className="hist">
                <span className="num muted">#{h.roundId}</span>
                <Pins picks={h.picks} result={o.round?.state === 1 ? o.round.result : undefined} small labels={labels} />
                <span className={`tag ${o.kind}`}>
                  {
                    {
                      in: "In",
                      live: o.score == null ? "Live" : `Live ${o.score}/5`,
                      won: `Won ${usdc(o.back ?? 0)}`,
                      lost: `${o.score}/5`,
                      refund: "Refunded",
                      old: "Done",
                    }[o.kind]
                  }
                </span>
              </li>
            ))}
        </ul>
      )}

      <h2 className="section-title">Settings</h2>
      <Appearance />
      <div className="setting">
        <div>
          <b>Sound and vibration</b>
          <p className="fine">Tumbler clicks, the door opening and the thud when a vault holds.</p>
        </div>
        <button className="switch" role="switch" aria-checked={sound} onClick={onSound}>
          <span className="visually-hidden">Sound and vibration</span>
        </button>
      </div>

      <h2 className="section-title">Wallet</h2>
      <div className="addr">
        <span className="mono">{address}</span>
        <button className="btn btn-ghost btn-small" onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <p className="fine">
        A throwaway devnet wallet kept in this browser. Play money only, and Safecrack pays the network fees. Clearing your browser data loses it.{" "}
        <a href={explorer(address)}>View on explorer</a>
      </p>
      {confirm ? (
        <div className="confirm" role="group" aria-label="Confirm new wallet">
          <span>Start over with a new wallet? This one and its tickets stay behind.</span>
          <div className="stack-row">
            <button className="btn btn-ghost" onClick={() => (setConfirm(false), onReset())}>
              Yes, new wallet
            </button>
            <button className="btn btn-ghost" onClick={() => setConfirm(false)}>
              Keep this one
            </button>
          </div>
        </div>
      ) : (
        <button className="btn btn-ghost" onClick={() => setConfirm(true)}>
          New wallet
        </button>
      )}
      {(canInstall || iosHint) && (
        <>
          <h2 className="section-title">Put it on your phone</h2>
          {canInstall ? (
            <button className="btn btn-ghost" onClick={onInstall}>
              Install Safecrack
            </button>
          ) : (
            <p className="fine">In Safari, tap Share, then Add to Home Screen. Safecrack opens full screen like an app.</p>
          )}
        </>
      )}
      <p className="fine about">
        <a href="../">What is Safecrack?</a> · <a href="https://github.com/themrbads/safecrack">Code</a>
      </p>
    </section>
  );
}

/**
 * The peak moment: a vault you played opens and its tumblers settle one by one against
 * your best combination. The result is already final on chain; the pacing only spaces it
 * out, and once a tumbler misses the rest settle fast. Skip jumps to the end.
 */
function Reveal({ round, s, entries, onClose }) {
  const close = useRef(null);
  const labels = s.pool.legs.map((l) => l.label);
  const outs = entries.map((h) => ({ h, o: outcome(h, s) }));
  const won = outs.filter(({ o }) => o.kind === "won").reduce((a, { o }) => a + o.back, 0);
  const cut = outs.reduce((a, { o }) => a + (o.cut ?? 0), 0);
  const top = outs.reduce((a, b) => ((b.o.score ?? 0) > (a.o.score ?? 0) ? b : a), outs[0]);
  const picks = top.h.picks;
  const best = top.o.score ?? 0;
  const voided = round.state === 2;
  const instant = voided || reducedMotion();
  const [shown, setShown] = useState(instant ? 5 : 0);
  const done = shown === 5;
  const hitAt = (i) => bit(picks, i) === bit(round.result, i);
  const hitsSoFar = FIVE.slice(0, shown).filter(hitAt).length;
  const slipped = hitsSoFar < shown;

  useEffect(() => {
    if (done) return;
    const delay = shown === 0 ? 800 : slipped ? 300 : shown === 4 ? 1600 : 650;
    const id = setTimeout(() => {
      feel.resolve(hitAt(shown));
      setShown(shown + 1);
    }, delay);
    return () => clearTimeout(id);
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!done) return;
    close.current?.focus({ focusVisible: false });
    if (voided) return;
    if (won > 0) feel.fanfare();
    else feel.thud();
  }, [done]); // eslint-disable-line react-hooks/exhaustive-deps

  const end = vaultEnd(round);
  const headline = !done
    ? slipped
      ? "A tumbler slipped"
      : `Vault #${round.id} is opening`
    : voided
      ? "Voided. Your stake is back."
      : won > 0
        ? round.paidScore === 5
          ? `Cracked. +${usdc(won)}`
          : `The valve paid you +${usdc(won)}`
        : end.kind === "held"
          ? "Vault held"
          : "Cracked by others";
  const subline = done && !voided && won === 0 ? `Your best: ${best} of 5` : null;
  const lamps = voided ? [] : FIVE.map((i) => (i < shown ? (hitAt(i) ? "hit" : "miss") : bit(picks, i) ? "y" : "n"));
  const open = done && won > 0;

  return (
    <div className="sheet-wrap" onKeyDown={(e) => e.key === "Escape" && (done ? onClose() : setShown(5))}>
      <div className={`sheet ${open ? "won" : ""}`} role="dialog" aria-modal="true" aria-labelledby="reveal-h">
        <p className="kicker">Vault #{round.id}</p>
        <div className={`reveal-door ${open ? "open" : ""} ${done && !open && !voided ? "held" : ""}`}>
          <Vault lamps={lamps} progress={voided ? null : shown / 5} spin={!done} />
          {open && !reducedMotion() && (
            <div className="burst" aria-hidden="true">
              {Array.from({ length: 14 }, (_, i) => (
                <i
                  key={i}
                  style={{
                    "--a": `${i * (360 / 14)}deg`,
                    "--d": `${(i % 3) * 60}ms`,
                  }}
                />
              ))}
            </div>
          )}
        </div>
        <h2 id="reveal-h" aria-live="polite">
          {headline}
          {subline && <span className="h-sub">{subline}</span>}
        </h2>
        {!voided && (
          <ol className="reveal">
            {labels.map((l, i) => {
              const res = bit(round.result, i);
              const on = i < shown;
              return (
                <li key={i} className={on ? (hitAt(i) ? "r-hit" : "r-miss") : "r-wait"}>
                  <span className={`pin small ${bit(picks, i) ? "y" : "n"}`}>{bit(picks, i) ? "Y" : "N"}</span>
                  <span className="r-label">{l}?</span>
                  <b className={on ? (res ? "y" : "n") : ""}>{on ? (res ? "Yes" : "No") : "…"}</b>
                </li>
              );
            })}
          </ol>
        )}
        {done && (
          <p className="muted">
            {voided
              ? "A price didn't arrive in time, so every ticket got its stake back and the vault carries on."
              : won > 0
                ? `Paid straight to your wallet. ${plural(round.winners, "ticket")} split ${usdc(round.pot)}.${cut ? ` ${usdc(cut)} went to the player you tailed.` : ""}`
                : round.winners > 0
                  ? `${plural(round.winners, "ticket")} split ${usdc(round.pot)}.`
                  : `Nobody got all five, so ${usdc(round.pot)} rolls into the next vault.`}
          </p>
        )}
        {done ? (
          <button ref={close} className="btn btn-primary wide" onClick={onClose}>
            {won > 0 ? "Collect and play on" : "To the next vault"}
          </button>
        ) : (
          <button className="btn btn-ghost wide" onClick={() => setShown(5)}>
            Skip
          </button>
        )}
      </div>
    </div>
  );
}

// ---------- app ----------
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
  return {
    canInstall: !!offer && !installed,
    iosHint: ios && !installed,
    install,
  };
}

export default function App() {
  const [wallet, setWallet] = useState(loadWallet);
  const owner = wallet.publicKey.toBase58();
  const [s, setS] = useState(null);
  const pending = useRef([]);
  const [err, setErr] = useState(null);
  const [tab, setTab] = useState(() => (new URLSearchParams(location.search).get("tail") ? "Tail" : "Play"));
  const [toast, setToast] = useState(null);
  const [step, setStep] = useState(null);
  const [busy, setBusy] = useState(false);
  const [funding, setFunding] = useState(null);
  const [lastBuy, setLastBuy] = useState(null);
  const [draft, setDraftState] = useState(() => readJson("safecrack.draft.v1", { picks: EMPTY }).picks);
  const [sound, setSoundState] = useState(feel.soundOn);
  const { shown } = useTheme();
  const [history, setHistory] = useState(() => readJson(`safecrack.history.${owner}`, []));
  const [seen, setSeen] = useState(() => readJson(`safecrack.seen.${owner}`, []));
  const [asked, setAsked] = useState(() => readJson(`safecrack.asked.${owner}`, false));
  const offset = useRef(0);
  const now = useNow(offset.current);
  const dev = useDevice();
  const wide = dev.form === "desktop";
  const { canInstall, iosHint, install } = useInstall();

  const shared = useMemo(() => {
    const raw = new URLSearchParams(location.search).get("tail");
    const m = raw && /^([1-9A-HJ-NP-Za-km-z]{32,44})-(\d{1,2})$/.exec(raw);
    return m && Number(m[2]) < 32 ? { owner: m[1], picks: Number(m[2]) } : null;
  }, []);

  function setDraft(picks) {
    setDraftState(picks);
    writeJson("safecrack.draft.v1", { picks });
  }
  function toggleSound() {
    feel.setSound(!sound);
    setSoundState(!sound);
  }

  async function refresh() {
    try {
      const st = await getState(owner);
      offset.current = st.now - Date.now() / 1000;
      // Forget an expectation once the server has caught up on it (or after a minute, whatever happened).
      pending.current = pending.current.filter((e) => e.owner === owner && Date.now() - e.at < 60_000 && !caughtUp(st, e));
      setS(withExpected(st, pending.current));
      setErr(null);
    } catch (e) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    setHistory(readJson(`safecrack.history.${owner}`, []));
    setSeen(readJson(`safecrack.seen.${owner}`, []));
    setAsked(readJson(`safecrack.asked.${owner}`, false));
    refresh();
    const id = setInterval(refresh, 4000);
    return () => clearInterval(id);
  }, [owner]); // eslint-disable-line react-hooks/exhaustive-deps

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
    const key = `safecrack.funded.${owner}`;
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
  }, [me, owner, funding]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (funding === "done" && me?.usdc > 0) setFunding(null);
  }, [me, funding]);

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
      writeJson(`safecrack.history.${owner}`, next);
      const e = expectAfterBuy(s, owner, { sig, ...args });
      pending.current = [...pending.current, e];
      setS((prev) => (prev ? withExpected(prev, [e]) : prev));
      setLastBuy(entry);
      feel.lockIn();
      if (args.poster) say("Tailed. If you both crack it, they get 5% of your share.");
      setTab("Play");
      setTimeout(refresh, 1500);
      setTimeout(refresh, 5000);
    } catch (e) {
      say(
        e.message.includes("RoundLocked")
          ? "That vault just locked. Your picks are kept for the next one."
          : `${e.message}. No play-USDC moved and your picks are still set.`,
        "bad",
      );
    } finally {
      setStep(null);
    }
  }

  async function onShare(t) {
    const url = `${location.origin}${location.pathname}?tail=${owner}-${t.picks}`;
    try {
      // Phones get the share sheet; on a computer a copied link is what people expect.
      if (dev.mobile && navigator.share)
        await navigator.share({
          title: "Tail my Safecrack combination",
          text: "Five tumblers, one vault. Tail my combination:",
          url,
        });
      else {
        await navigator.clipboard.writeText(url);
        say("Link copied. Anyone who opens it can tail your combination.");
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
      writeJson(`safecrack.asked.${owner}`, true);
      say("Thanks, that helps a lot.");
    } catch (e) {
      say(e.message, "bad");
    } finally {
      setBusy(false);
    }
  }

  // A vault you played has a result you haven't seen yet: show the reveal.
  const reveal = useMemo(() => {
    if (!s) return null;
    const mine = history.filter((h) => h.pool === s.pool.address);
    const r = s.recent.find((x) => !seen.includes(`${s.pool.address}:${x.id}`) && mine.some((h) => h.roundId === x.id));
    return r ? { round: r, entries: mine.filter((h) => h.roundId === r.id) } : null;
  }, [s, history, seen]);
  function closeReveal() {
    const next = [...seen, `${s.pool.address}:${reveal.round.id}`].slice(-50);
    setSeen(next);
    writeJson(`safecrack.seen.${owner}`, next);
  }

  const settledRounds = s ? new Set(history.filter((h) => ["won", "lost", "refund"].includes(outcome(h, s).kind)).map((h) => h.roundId)).size : 0;
  const wantFeedback = !asked && settledRounds >= 3;
  const showRail = wide || tab === "Play";

  return (
    <div className="app">
      <header className="top">
        <a className="brand" href="../" aria-label="Safecrack, about">
          <svg className="mark" width="28" height="28" viewBox="0 0 32 32" aria-hidden="true">
            <circle cx="16" cy="16" r="13" fill="none" stroke="currentColor" strokeWidth="2.5" />
            <path d="M16 1.5l-2.6 3.6h5.2z" fill="currentColor" />
            <circle cx="16" cy="16" r="7.5" fill="currentColor" />
            <rect x="14.9" y="10" width="2.2" height="6" rx="1.1" style={{ fill: "var(--bg)" }} />
          </svg>
          <span>Safecrack</span>
          <span className="badge">devnet</span>
        </a>
        <nav className="tabs" aria-label="Main">
          {TABS.map((t) => (
            <button key={t} className={t === tab ? "on" : ""} aria-current={t === tab ? "page" : undefined} onClick={() => setTab(t)}>
              <Icon name={t} />
              {TAB_LABEL[t]}
            </button>
          ))}
        </nav>
        <div className="top-end">
          {canInstall && (
            <button className="btn btn-ghost btn-small install" onClick={install}>
              Install
            </button>
          )}
          <button className="icon-btn theme-btn theme-quick" aria-pressed={shown === "light"} onClick={theme.toggle} title="Light or dark">
            <Icon name="Sun" className="icon-sun" />
            <Icon name="Moon" className="icon-moon" />
            <span className="visually-hidden">Light theme</span>
          </button>
          <button className="icon-btn" aria-pressed={sound} onClick={toggleSound} title={sound ? "Sound on" : "Sound off"}>
            <Icon name={sound ? "SoundOn" : "SoundOff"} />
            <span className="visually-hidden">Sound and vibration</span>
          </button>
          <button className="balance" onClick={() => setTab("You")} aria-label={`Balance ${usdc(me?.usdc ?? 0)} play-USDC`}>
            <span className="num">{usdc(me?.usdc ?? 0)}</span>
            <span className="unit">play-USDC</span>
          </button>
        </div>
      </header>

      {!s && !err && (
        <div className="skeleton" aria-label="Loading">
          <div className="sk sk-door" />
          <div className="sk sk-row" />
          <div className="sk sk-row" />
          <div className="sk sk-row" />
        </div>
      )}
      {err && !s && (
        <div className="empty bad offline" role="alert">
          <Vault className="waiting" />
          <p>Can't reach the Safecrack vault server right now.</p>
          <button className="btn btn-ghost" onClick={refresh}>
            Try again
          </button>
        </div>
      )}

      {s && (
        <main className={wide ? "split" : ""}>
          {showRail && (
            <aside className="rail" aria-label="This vault">
              <VaultBoard s={s} now={now} draft={tab === "Play" ? draft : null} />
              {wide && tab !== "Live" && <Live s={s} me={me} now={now} history={history} compact />}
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
            {tab === "Play" && (
              <Play
                s={s}
                me={me}
                now={now}
                onBuy={onBuy}
                step={step}
                lastBuy={lastBuy}
                onShare={onShare}
                onAnother={() => setLastBuy(null)}
                funding={funding}
                onFaucet={onFaucet}
                busy={busy}
                firstVisit={history.length === 0}
                draft={draft}
                setDraft={setDraft}
                input={dev.input}
              />
            )}
            {tab === "Tail" && <Tail s={s} me={me} onBuy={onBuy} step={step} shared={shared} onShare={onShare} draft={draft} />}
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
                sound={sound}
                onSound={toggleSound}
              />
            )}
          </div>
        </main>
      )}

      {s && reveal && <Reveal key={reveal.round.id} round={reveal.round} s={s} entries={reveal.entries} onClose={closeReveal} />}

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
