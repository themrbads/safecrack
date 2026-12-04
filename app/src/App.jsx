import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { loadWallet, resetWallet, faucet, buyTicket, sendFeedback } from "./chain.js";
import { getState, usdc, short, mmss, explorer } from "./api.js";
import { renderRoll } from "./roll.js";
import { setVault } from "./vault.js";
import { SYMBOL, LOCKUP, WORD } from "./logo.js";
import * as feel from "./feel.js";
import * as theme from "./theme.js";
import { useDevice } from "./device.js";

const TABS = ["Play", "Tail", "Live", "You"];
const TAB_LABEL = { Play: "Vault", Tail: "Tail", Live: "Live", You: "You" };
const FEEDS = ["SOL", "BTC"];
const FIVE = [0, 1, 2, 3, 4];
const EMPTY = [null, null, null, null, null];
const LAST_CALL = 60; // seconds before the lock when the timer turns to the signal colour
const HANDOFF = 10; // under this, a new ticket goes into the following vault instead
const MILESTONES = [300, 60, 30, 10];
// A ticket waits this long before it is sent, with an Undo button, so a wrong tap costs
// nothing. Sending is irreversible on chain; waiting a moment first is what makes undo possible.
const UNDO_SECS = 3;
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
const pct = (n, d = 2) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(d)}%`;
const money = (n) => `${usdc(n)} play-USDC`;
const clock = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const two = (i) => String(i + 1).padStart(2, "0");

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
  if (leg.kind === 0) return `Yes if ${a} is higher when the vault settles than at the lock.`;
  if (leg.kind === 1) return `Yes if ${a}'s percent change from lock to settle is bigger than ${FEEDS[leg.b]}'s.`;
  if (leg.kind === 2) return `Yes if ${a} moves more than ${(leg.bps / 100).toFixed(2)}% between lock and settle, up or down.`;
  return "Yes or no is set when the vault settles.";
}

/** Where a round stands, as the one status vocabulary used everywhere. */
function roundStatus(r, s) {
  if (s.taking.some((x) => x.id === r.id)) return { kind: "open", text: "Open" };
  if (s.running?.id === r.id) return { kind: "locked", text: "Locked" };
  if (r.state === 2) return { kind: "cancelled", text: "Cancelled" };
  if (r.winners > 0) return { kind: "paid", text: "Paid out" };
  return { kind: "settled", text: "Settled", carried: true };
}

function Chip({ status }) {
  return (
    <span className={`chip chip-${status.kind}`}>
      {status.text}
      {status.carried && <span className="chip-mod">Carried over</span>}
    </span>
  );
}

function useNow(offset) {
  const [t, setT] = useState(() => Date.now() / 1000 + offset);
  useEffect(() => {
    const id = setInterval(() => setT(Date.now() / 1000 + offset), 1000);
    return () => clearInterval(id);
  }, [offset]);
  return t;
}

/** The round a new ticket goes into: the next to lock, unless it locks in under ten seconds. */
function targetOf(s, now) {
  const [a, b] = s.taking;
  if (!a) return { round: null, handoff: null };
  if (a.lock - now < HANDOFF && b) return { round: b, handoff: a };
  return { round: a, handoff: null };
}

// ---------- pieces ----------
function Figure({ value, className }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) renderRoll(ref.current, value);
  }, [value]);
  return <span ref={ref} className={`num ${className}`} role="img" />;
}

/** The vault door. Lamps: "" unset, "y", "n", "hit", "miss". */
function Vault({ lamps = [], progress = null, className = "" }) {
  const ref = useRef(null);
  const key = lamps.join(",");
  useEffect(() => {
    setVault(ref.current, { lamps, progress });
  }, [key, progress]); // eslint-disable-line react-hooks/exhaustive-deps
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
      <path d={paths[name]} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** A finished combination as five pins. With `result`, wrong pins show struck. */
function Pins({ picks, result, small, labels }) {
  return (
    <span
      className={`pins ${small ? "small" : ""}`}
      role="img"
      aria-label={FIVE.map((i) => {
        const wrong = result != null && bit(picks, i) !== bit(result, i);
        return `${labels?.[i] ?? `call ${i + 1}`}: ${bit(picks, i) ? "yes" : "no"}${wrong ? ", missed" : ""}`;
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

/** A combination still being set: empty slots for calls not made yet. */
function DraftPins({ picks }) {
  return (
    <span className="pins" aria-hidden="true">
      {picks.map((p, i) => (
        <span key={i} className={`pin ${p === null ? "" : p ? "y" : "n"}`}>
          {p === null ? "" : p ? "Y" : "N"}
        </span>
      ))}
    </span>
  );
}

/** The pot of the next vault to lock: snaps to the new value and shows what just came in. */
function Pot({ s, round }) {
  const pot = s.pool.carry + (round?.stakes ?? 0);
  // Coalesce quick changes (a burst of tickets between polls) into one "+" chip.
  const prev = useRef(pot);
  const [bump, setBump] = useState(null);
  useEffect(() => {
    if (pot <= prev.current) {
      prev.current = pot;
      return;
    }
    const id = setTimeout(() => {
      setBump({ v: pot - prev.current, id: Date.now() });
      prev.current = pot;
    }, 300);
    return () => clearTimeout(id);
  }, [pot]);
  useEffect(() => {
    if (!bump) return;
    const id = setTimeout(() => setBump(null), 2400);
    return () => clearTimeout(id);
  }, [bump]);
  // Screen readers hear the pot at most once every 15 seconds.
  const [said, setSaid] = useState("");
  const lastSaid = useRef(0);
  useEffect(() => {
    if (Date.now() - lastSaid.current < 15_000) return;
    lastSaid.current = Date.now();
    setSaid(`Pot ${money(pot)}`);
  }, [pot]);

  return (
    <div className="pot">
      <span className="label">{round ? `Pot · vault #${round.id}` : "Pot"}</span>
      <div className="pot-line">
        <Figure value={usdc(pot)} className="pot-num" />
        {bump && (
          <span key={bump.id} className="pot-bump num" aria-hidden="true">
            +{usdc(bump.v)}
          </span>
        )}
      </div>
      <span className="pot-unit">play-USDC</span>
      {s.pool.carry > 0 && (
        <p className="pot-carry">
          <span className="num">{usdc(s.pool.carry)}</span> carried over from {plural(s.pool.roundsWithoutWin, "held vault")}
        </p>
      )}
      <span className="visually-hidden" aria-live="polite">
        {said}
      </span>
    </div>
  );
}

/** Every vault in flight, one row each, with its status and a labelled timer. */
function RoundRail({ s, now }) {
  const rows = [
    ...s.taking.map((r) => ({ r, timer: ["Closes in", mmss(r.lock - now)] })),
    ...(s.running ? [{ r: s.running, timer: now >= s.running.end ? ["Settling", ""] : ["Settles in", mmss(s.running.end - now)] }] : []),
    ...(s.recent[0] ? [{ r: s.recent[0], timer: s.recent[0].state === 2 ? ["Refunded", ""] : ["Pot", usdc(s.recent[0].pot)] }] : []),
  ];
  return (
    <ul className="rounds" aria-label="Vaults">
      {rows.map(({ r, timer: [label, value] }) => {
        const st = roundStatus(r, s);
        const last = st.kind === "open" && r.id === s.taking[0]?.id && r.lock - now < LAST_CALL;
        return (
          <li key={r.id} className={`round round-${st.kind}`}>
            <span className="round-id num">#{r.id}</span>
            <Chip status={st} />
            <span className={`round-timer ${last ? "is-last" : ""}`}>
              <span className="round-tl">{label}</span>
              {value && <b className="num">{value}</b>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Held({ s }) {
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
          <i key={i} className={i < held ? "on" : ""} />
        ))}
      </span>
      <p className="fine">After {s.pool.valveRounds} held vaults in a row, the best score is paid out.</p>
    </div>
  );
}

/** The right rail on the Vault tab: the door, the pot, every vault in flight. */
function Rail({ s, now, draft }) {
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

/** Phones: the one line that matters above the calls. The full rail sits below them. */
function Strip({ s, now }) {
  const next = s.taking[0];
  if (!next) return null;
  const left = next.lock - now;
  return (
    <div className="strip">
      <span className="num">Vault #{next.id}</span>
      <span className={`strip-timer ${left < LAST_CALL ? "is-last" : ""}`}>
        Closes in <b className="num">{mmss(left)}</b>
      </span>
      <span className="strip-pot">
        <b className="num">{usdc(s.pool.carry + next.stakes)}</b> in the pot
      </span>
    </div>
  );
}

const STEPS = [
  ["preparing", "Preparing your ticket"],
  ["sending", "Sending to Solana"],
];
function BuyTrack({ step }) {
  // Signing happens on this device and is instant, so it is part of preparing.
  const at = step === "sending" ? 1 : 0;
  return (
    <div className="track" role="status">
      <span className="track-bar" aria-hidden="true">
        {STEPS.map(([k], j) => (
          <i key={k} className={j < at ? "done" : j === at ? "now" : ""} />
        ))}
      </span>
      <span>{STEPS[at][1]}…</span>
    </div>
  );
}

/** A ticket waiting to be sent: a draining bar, the seconds left and Undo. Focus moves to
 *  Undo so a keyboard or screen-reader user hears the countdown once and can cancel at once. */
function Pending({ queued, onUndo, cut }) {
  const undo = useRef(null);
  useEffect(() => {
    undo.current?.focus({ focusVisible: false });
  }, []);
  const left = Math.max(1, Math.ceil((queued.until - Date.now()) / 1000));
  const poster = queued.args.poster;
  return (
    <div className="pending">
      <span className="pending-bar" aria-hidden="true">
        <i style={{ animationDuration: `${queued.wait}s` }} />
      </span>
      <span className="pending-text" aria-hidden="true">
        {poster ? `Tailing ${short(poster)} in` : "Locking your ticket in"} <b className="num">{left}</b>
        {poster && cut != null && <span className="fine"> If it wins, {cut}% of your share goes to them.</span>}
      </span>
      <button
        ref={undo}
        className="btn btn-ghost btn-small"
        onClick={onUndo}
        aria-label={`Undo. ${poster ? "This tail" : "Your ticket"} sends in ${queued.wait} seconds${poster && cut != null ? `, and if it wins ${cut}% of your share goes to ${short(poster)}` : ""}.`}
      >
        Undo
      </button>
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
          <span key={m} className={`${m === mine ? "is-mine" : ""} ${c ? "has" : ""}`} style={{ "--heat": c / max }} title={plural(c, "ticket")}>
            <span className="crowd-pins">
              {FIVE.map((i) => (
                <i key={i} className={bit(m, i) ? "y" : "n"} />
              ))}
            </span>
            <b className="num">{c || ""}</b>
          </span>
        ))}
      </div>
      <figcaption className="fine">
        {round.tickets
          ? `${plural(round.tickets, "ticket")} on ${used} of 32 combinations in vault #${round.id}. Each cell shows its five calls, filled for yes.`
          : `No tickets in vault #${round.id} yet. Each cell is one of the 32 combinations.`}
        {mine != null && " Yours is outlined."}
      </figcaption>
    </figure>
  );
}

/** Spoken countdown for screen readers: a few fixed points, not every second. */
function useMilestones(round, now) {
  const [msg, setMsg] = useState("");
  const said = useRef({});
  const left = round ? Math.floor(round.lock - now) : null;
  useEffect(() => {
    if (left == null) return;
    const hit = MILESTONES.find((m) => left <= m && left > m - 5);
    const key = `${round.id}:${hit}`;
    if (hit && !said.current[key]) {
      said.current[key] = true;
      setMsg(hit >= 60 ? `Vault #${round.id} closes in ${plural(hit / 60, "minute")}.` : `Vault #${round.id} closes in ${hit} seconds.`);
    }
  }, [left, round?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return msg;
}

// ---------- tabs ----------
function Receipt({ s, me, now, lastBuy, round, onShare, onAnother }) {
  const labels = s.pool.legs.map((l) => l.label);
  const status = lastBuy.status ?? "sent";
  return (
    <section className="receipt" aria-labelledby="receipt-h">
      <div className="receipt-head">
        <span className={`stamp stamp-${status}`}>{status === "landed" ? "Locked in" : status === "unknown" ? "Not seen yet" : "Sent"}</span>
        <h2 id="receipt-h">{status === "landed" ? `Your ticket is in vault #${lastBuy.roundId}` : `Ticket sent to vault #${lastBuy.roundId}`}</h2>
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
        <button className="btn btn-primary" onClick={() => onShare(lastBuy)}>
          Share so friends can tail it
        </button>
        <button className="btn btn-ghost" onClick={onAnother}>
          Set another ticket
        </button>
      </div>
    </section>
  );
}

function Play({ s, me, now, target, onBuy, queued, onUndo, step, lastBuy, onShare, onAnother, funding, onFaucet, busy, firstVisit, draft, setDraft, input }) {
  const { round, handoff } = target;
  const [help, setHelp] = useState(null);
  const picks = draft;
  const spoken = useMilestones(s.taking[0], now);
  // Keyboard: Y or N sets the next call, Backspace clears the last one, Enter locks the ticket.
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
      <section className="waiting">
        <Vault />
        <p>The next vault opens in a moment.</p>
      </section>
    );

  const mineIn = lastBuy && s.taking.find((r) => r.id === lastBuy.roundId);
  if (mineIn) return <Receipt s={s} me={me} now={now} lastBuy={lastBuy} round={mineIn} onShare={onShare} onAnother={onAnother} />;

  const picked = picks.filter((p) => p !== null).length;
  const ready = picked === 5;
  const mask = toMask(picks);
  const owned = ready && holds(s, me?.address, round.id, mask);
  const broke = !!me && me.usdc < s.pool.stake;
  const buying = step !== null || !!queued;
  const already = ready ? (round.pickCounts[mask] ?? 0) : 0;
  const nextUp = picks.findIndex((p) => p === null);
  const left = round.lock - now;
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
    <section aria-labelledby="play-h" className="builder">
      <div className="builder-head">
        <div>
          <span className="label">Vault #{round.id}</span>
          <h2 id="play-h">Set five calls</h2>
        </div>
        <div className="progress" aria-live="polite">
          <span className="notches" aria-hidden="true">
            {picks.map((p, i) => (
              <i key={i} className={p === null ? "" : "on"} />
            ))}
          </span>
          <span className="num">{picked} of 5 set</span>
        </div>
      </div>
      {handoff ? (
        <p className="note signal" role="status">
          Vault #{handoff.id} is closing. Your ticket goes into vault #{round.id}.
        </p>
      ) : (
        left < LAST_CALL && (
          <p className="note signal">
            Vault #{round.id} closes in <span className="num">{mmss(left)}</span>. A ticket set in the last {HANDOFF} seconds goes into the next vault.
          </p>
        )
      )}
      {firstVisit && !handoff && left >= LAST_CALL && (
        <p className="coach">Each call is a yes-or-no on where prices go before this vault settles. Get all five right and you split the pot.</p>
      )}
      <ol className="calls">
        {s.pool.legs.map((leg, i) => {
          const yes = round.pickCounts.reduce((sum, c, p) => sum + (bit(p, i) ? c : 0), 0);
          const lean = round.tickets >= 3 ? Math.round((100 * yes) / round.tickets) : null;
          const p = picks[i];
          return (
            <li key={i} className={`call ${p === null ? "" : "is-set"} ${i === nextUp ? "is-next" : ""}`}>
              <span className="call-n num" aria-hidden="true">
                {two(i)}
              </span>
              <div className="call-q">
                <b id={`leg-${i}`}>{leg.label}?</b>
                <div className="call-meta">
                  <button className="btn-link help-btn" aria-expanded={help === i} aria-controls={`help-${i}`} onClick={() => setHelp(help === i ? null : i)}>
                    What counts as yes
                  </button>
                  {lean !== null && (
                    <span className="lean">
                      <span className="lean-bar" style={{ "--yes": `${lean}%` }} aria-hidden="true" />
                      <span className="num">{lean}% of {round.tickets} said yes</span>
                    </span>
                  )}
                </div>
                {help === i && (
                  <p className="help" id={`help-${i}`}>
                    {legHelp(leg)}
                  </p>
                )}
              </div>
              <div className="keys" role="group" aria-labelledby={`leg-${i}`}>
                {[true, false].map((v) => (
                  <button key={String(v)} className="key" aria-pressed={p === v} disabled={buying} onClick={() => set(i, v)}>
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
              ? `${5 - picked} still to set`
              : owned
                ? "You already hold this ticket"
                : already
                  ? `${plural(already, "ticket")} already on these calls`
                  : "Nobody has these calls yet"}
          </span>
          {picked > 0 && !buying && (
            <button className="btn-link" onClick={() => setDraft(EMPTY)}>
              Clear
            </button>
          )}
        </div>
        {queued ? (
          <Pending queued={queued} onUndo={onUndo} cut={s.pool.posterCutBps / 100} />
        ) : step !== null ? (
          <BuyTrack step={step} />
        ) : broke ? (
          <button className="btn btn-primary btn-wide" disabled={funds} onClick={onFaucet}>
            {funds ? "Adding your play-USDC…" : "Add 50 play-USDC, free"}
          </button>
        ) : (
          <button className="btn btn-primary btn-wide lock-btn" disabled={!ready || owned} onClick={() => onBuy({ roundId: round.id, picks: mask })}>
            {!ready ? `Set ${5 - picked} more ${5 - picked === 1 ? "call" : "calls"}` : owned ? "Already in this vault" : `Lock ticket · ${money(s.pool.stake)}`}
          </button>
        )}
        {input === "mouse" && (
          <p className="kbd-hint" aria-hidden="true">
            <kbd>Y</kbd> <kbd>N</kbd> set the next call · <kbd>⌫</kbd> clear last · <kbd>Enter</kbd> lock · <kbd>Esc</kbd> cancel a lock
          </p>
        )}
      </div>
      <p className="fine rules">All five right splits the pot. If nobody gets all five, it carries over to the next vault. Network fees are on us.</p>
      <span className="visually-hidden" role="status">
        {spoken}
      </span>
    </section>
  );
}

function Tail({ s, me, target, onBuy, queued, onUndo, step, shared, onShare, draft }) {
  const round = target.round;
  const buying = step !== null || !!queued;
  const broke = !!me && me.usdc < s.pool.stake;
  const labels = s.pool.legs.map((l) => l.label);
  const cut = s.pool.posterCutBps / 100;
  const tailsOf = (owner, picks) => s.tickets.filter((x) => x.poster === owner && x.picks === picks).length;
  const originals = s.tickets
    .filter((t) => !t.poster && t.owner !== me?.address)
    .filter((t, i, all) => all.findIndex((x) => x.owner === t.owner && x.picks === t.picks) === i)
    .map((t) => ({ ...t, tails: tailsOf(t.owner, t.picks) }))
    .sort((a, b) => b.tails - a.tails)
    .slice(0, 20);

  // One tap queues the tail; the pending row states the terms and offers Undo before it sends.
  const tailAction = (owner, picks) => {
    const have = round && holds(s, me?.address, round.id, picks);
    if (queued && queued.args.poster === owner && queued.args.picks === picks) return <Pending queued={queued} onUndo={onUndo} cut={cut} />;
    return (
      <button className="btn btn-ghost btn-small" disabled={!round || buying || have || broke} onClick={() => onBuy({ roundId: round.id, picks, poster: owner })}>
        {have ? "You hold it" : broke ? "Need play-USDC" : `Tail · ${usdc(s.pool.stake)}`}
      </button>
    );
  };

  return (
    <section className="page" aria-labelledby="tail-h">
      <header className="page-head">
        <h2 id="tail-h">Tail a ticket</h2>
        <p>
          Copy someone's five calls into vault #{round?.id ?? "…"} for {money(s.pool.stake)}. If your copy wins, they get {cut}% of your share.
        </p>
      </header>

      {shared && (
        <div className="shared">
          <span className="label">Shared with you</span>
          <div className="tail-row">
            <span className="mono">{shared.owner === me?.address ? "Your ticket" : short(shared.owner)}</span>
            <Pins picks={shared.picks} labels={labels} />
            <div className="tail-act">
              {shared.owner === me?.address ? (
                <button className="btn btn-ghost btn-small" onClick={() => onShare({ picks: shared.picks })}>
                  Share again
                </button>
              ) : (
                tailAction(shared.owner, shared.picks)
              )}
            </div>
          </div>
        </div>
      )}

      <h3 className="sub-head">Most tailed</h3>
      {originals.length === 0 ? (
        <p className="empty">Nobody else's tickets to tail yet. Lock one in and share it, and friends can tail you.</p>
      ) : (
        <ol className="tails">
          {originals.map((t, n) => (
            <li key={t.address} className="tail-row">
              <span className="tail-rank num" aria-hidden="true">
                {two(n)}
              </span>
              <span className="tail-who">
                <span className="mono">{short(t.owner)}</span>
                <span className="fine num">
                  #{t.roundId} · {t.tails ? `${t.tails} tailing` : "no tails yet"}
                </span>
              </span>
              <Pins picks={t.picks} small labels={labels} />
              <div className="tail-act">{tailAction(t.owner, t.picks)}</div>
            </li>
          ))}
        </ol>
      )}

      {round && (
        <>
          <h3 className="sub-head">Where the crowd is</h3>
          <Crowd round={round} mine={draft.every((p) => p !== null) ? toMask(draft) : null} />
        </>
      )}
    </section>
  );
}

/** What the live prices say about one call right now. */
function evidence(leg, move) {
  const a = move(leg.a);
  if (a == null) return "Waiting for prices";
  if (leg.kind === 0) return `${FEEDS[leg.a]} ${pct(a, 3)}`;
  if (leg.kind === 1) {
    const b = move(leg.b);
    return b == null ? "Waiting for prices" : `${FEEDS[leg.a]} ${pct(a, 3)} vs ${FEEDS[leg.b]} ${pct(b, 3)}`;
  }
  if (leg.kind === 2) return `${FEEDS[leg.a]} moved ${Math.abs(a).toFixed(3)}% of ${(leg.bps / 100).toFixed(2)}%`;
  return "";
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
  const starting = r && r.liveMask == null;
  const settling = r && !starting && now >= r.end;
  const dollars = (n) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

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
          {starting ? (
            <div className="note">
              <p>Locked. Waiting for the Pyth start prices, which can take up to {Math.round(s.pool.priceWindowSecs / 60)} minutes after the lock.</p>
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
                      {FEEDS.map((k, i) => (
                        <tr key={k}>
                          <th scope="row">{k}</th>
                          <td className="r num">{r.start?.[i]?.price ? dollars(r.start[i].price) : "–"}</td>
                          <td className="r num">{dollars(s.prices[k].price)}</td>
                          <td className="r num">{move(i) == null ? "–" : pct(move(i), 3)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="table-wrap">
                  <table className="table">
                    <caption className="label">The five calls so far</caption>
                    <tbody>
                      {s.pool.legs.map((leg, i) => {
                        const y = bit(r.liveMask, i);
                        return (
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
                      <span className="num">{score(t.picks, r.liveMask)} of 5 matching so far</span>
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
                const won = my.filter((o) => o.kind === "won").reduce((a, o) => a + o.back, 0);
                const you = won > 0 ? `+${usdc(won)}` : my.length ? `${Math.max(...my.map((o) => o.score ?? 0))} of 5` : "–";
                return (
                  <tr key={x.id}>
                    <th scope="row" className="num past-id">
                      #{x.id}
                      <Chip status={roundStatus(x, s)} />
                    </th>
                    <td>{x.state === 1 ? <Pins picks={x.result} small labels={labels} /> : "–"}</td>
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
    </section>
  );
}

const THEMES = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
];

/** The device's setting (the default), light or dark, as three radio buttons. */
function Appearance() {
  const { pref } = useTheme();
  return (
    <div className="setting">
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
    <section className="page you">
      <header className="page-head">
        <span className="label">Balance</span>
        <div className="balance-big">
          <Figure value={usdc(me?.usdc ?? 0)} className="big-num" /> <span className="pot-unit">play-USDC</span>
        </div>
      </header>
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
        <button className="btn btn-primary" disabled={busy} onClick={onFaucet}>
          Add 50 play-USDC, free
        </button>
      ) : (
        <p className="fine">Free top-ups open when you're under 25.00.</p>
      )}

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
                    <td className="r num">
                      {
                        {
                          in: "Open",
                          live: o.score == null ? "Locked" : `${o.score} of 5 so far`,
                          won: `Won ${usdc(o.back ?? 0)}`,
                          lost: `${o.score} of 5`,
                          refund: "Refunded",
                          old: "Done",
                        }[o.kind]
                      }
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}

      <h3 className="sub-head">Settings</h3>
      <Appearance />
      <div className="setting">
        <div>
          <b id="sound-label">Sound and vibration</b>
          <p className="fine">Clicks when you set a call, and a short sound when a vault settles.</p>
        </div>
        <button className="switch" role="switch" aria-checked={sound} aria-labelledby="sound-label" onClick={onSound} />
      </div>

      <h3 className="sub-head">Wallet</h3>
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
        <div className="review" role="group" aria-label="Confirm new wallet">
          <p>Start over with a new wallet? This one and its tickets stay behind.</p>
          <div className="row-actions">
            <button className="btn btn-ghost btn-small" onClick={() => (setConfirm(false), onReset())}>
              Yes, new wallet
            </button>
            <button className="btn btn-ghost btn-small" onClick={() => setConfirm(false)}>
              Keep this one
            </button>
          </div>
        </div>
      ) : (
        <button className="btn btn-ghost btn-small" onClick={() => setConfirm(true)}>
          New wallet
        </button>
      )}
      {(canInstall || iosHint) && (
        <>
          <h3 className="sub-head">Put it on your phone</h3>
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
 * A vault you played has settled: its five results land one by one against your best ticket.
 * The result is already final on chain; the pacing only spaces it out. About 0.7 s a call,
 * the last one a beat longer; after a miss the rest land faster. Skip jumps to the end.
 * A hit and a miss move the same way and differ only in what they say.
 */
function Reveal({ round, s, entries, onClose }) {
  const close = useRef(null);
  const box = useRef(null);
  const labels = s.pool.legs.map((l) => l.label);
  const outs = entries.map((h) => ({ h, o: outcome(h, s) }));
  const won = outs.filter(({ o }) => o.kind === "won").reduce((a, { o }) => a + o.back, 0);
  const cut = outs.reduce((a, { o }) => a + (o.cut ?? 0), 0);
  const paid = entries.length * s.pool.stake;
  const top = outs.reduce((a, b) => ((b.o.score ?? 0) > (a.o.score ?? 0) ? b : a), outs[0]);
  const picks = top.h.picks;
  const best = top.o.score ?? 0;
  const voided = round.state === 2;
  const instant = voided || reducedMotion();
  const [shown, setShown] = useState(instant ? 5 : 0);
  const done = shown === 5;
  const hitAt = (i) => bit(picks, i) === bit(round.result, i);
  const firstMiss = FIVE.slice(0, shown).findIndex((i) => !hitAt(i));
  const profit = won > paid; // a return at or below what you paid is not a win

  useEffect(() => {
    box.current?.focus();
  }, []);
  useEffect(() => {
    if (done) return;
    const base = shown === 4 ? 1000 : 700;
    const id = setTimeout(
      () => {
        feel.resolve(hitAt(shown));
        setShown(shown + 1);
      },
      firstMiss >= 0 ? base * 0.4 : base,
    );
    return () => clearTimeout(id);
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!done) return;
    close.current?.focus();
    if (profit) feel.fanfare();
  }, [done]); // eslint-disable-line react-hooks/exhaustive-deps

  const lamps = voided ? [] : FIVE.map((i) => (i < shown ? (hitAt(i) ? "hit" : "miss") : bit(picks, i) ? "y" : "n"));
  const figure = voided ? `${usdc(paid)}` : won > 0 ? `+${usdc(won)}` : "0.00";
  const verdict = voided
    ? "Refunded. A price was late, so every ticket got its play-USDC back."
    : won > 0
      ? profit
        ? round.paidScore === 5
          ? `You got all five. ${plural(round.winners, "ticket")} split ${money(round.pot)}.`
          : `No one got all five, so the safety valve paid the best score, ${round.paidScore} of 5.`
        : `Returned to your wallet. You paid ${money(paid)} for this vault.`
      : round.winners > 0
        ? `You matched ${best} of 5. ${plural(round.winners, "ticket")} split ${money(round.pot)}.`
        : `You matched ${best} of 5. Nobody got all five, so ${money(round.pot)} carries over to the next vault.`;
  const spoken = done ? `Vault ${round.id} settled. ${won > 0 ? `${usdc(won)} play-USDC back.` : voided ? "" : "Nothing back."} ${verdict}` : "";

  return (
    <div className="sheet-wrap" onKeyDown={(e) => e.key === "Escape" && (done ? onClose() : setShown(5))}>
      <div ref={box} tabIndex={-1} className="sheet" role="dialog" aria-modal="true" aria-labelledby="reveal-h">
        <div className="sheet-top">
          <span className="label num">Vault #{round.id}</span>
          <span className="label">{!done ? "Settling" : voided ? "Cancelled" : "Settled"}</span>
        </div>
        <div className="sheet-body">
          <Vault lamps={lamps} progress={voided ? null : shown / 5} className="sheet-door" />
          <div className="sheet-result">
            <h2 id="reveal-h">{!done ? (firstMiss >= 0 ? `Missed call ${firstMiss + 1} of 5` : `Settling vault #${round.id}`) : "Your result"}</h2>
            {done && (
              <>
                <p className="sheet-figure">
                  <span className="num">{figure}</span> <span className="pot-unit">play-USDC</span>
                </p>
                <p className="sheet-verdict">{verdict}</p>
                {cut > 0 && <p className="fine">{usdc(cut)} went to the player you tailed.</p>}
              </>
            )}
          </div>
        </div>
        {!voided && (
          <ol className="reveal-list" aria-hidden={!done}>
            {labels.map((l, i) => {
              const on = i < shown;
              const hit = hitAt(i);
              return (
                <li key={i} className={on ? (hit ? "is-hit" : "is-miss") : "is-wait"}>
                  <span className="call-n num">{two(i)}</span>
                  <span className="r-label">{l}?</span>
                  <span className="r-you">You {bit(picks, i) ? "Yes" : "No"}</span>
                  <span className="r-out">{on ? (hit ? "✓ Hit" : "✗ Miss") : "…"}</span>
                </li>
              );
            })}
          </ol>
        )}
        {done ? (
          <button ref={close} className="btn btn-primary btn-wide" onClick={onClose}>
            Back to the open vault
          </button>
        ) : (
          <button className="btn btn-ghost btn-wide" onClick={() => setShown(5)}>
            Skip
          </button>
        )}
        <span className="visually-hidden" role="status">
          {spoken}
        </span>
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

function Brand() {
  return (
    <a className="brand" href="../" aria-label="Safecrack, about">
      <svg className="lockup" viewBox={LOCKUP.viewBox} fill="currentColor" aria-hidden="true">
        <g transform={LOCKUP.symbol}>
          <path d={SYMBOL.sm.ring} />
          <path className="idx" d={SYMBOL.sm.index} />
        </g>
        <path transform={LOCKUP.word} d={WORD} />
      </svg>
      <span className="badge">Devnet</span>
    </a>
  );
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
  const [queued, setQueued] = useState(null);
  const [draft, setDraftState] = useState(() => readJson("safecrack.draft.v1", { picks: EMPTY }).picks);
  const [sound, setSoundState] = useState(feel.soundOn);
  const [history, setHistory] = useState(() => readJson(`safecrack.history.${owner}`, []));
  const [seen, setSeen] = useState(() => readJson(`safecrack.seen.${owner}`, []));
  const [asked, setAsked] = useState(() => readJson(`safecrack.asked.${owner}`, false));
  const offset = useRef(0);
  const now = useNow(offset.current);
  const dev = useDevice();
  const { shown: shownTheme } = useTheme();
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
      // Forget an expectation once the server has caught up on it (the ticket landed), or after a
      // minute without it (we can't tell what happened, so the receipt says so).
      const keep = [];
      const ended = {};
      for (const e of pending.current) {
        if (e.owner !== owner) continue;
        if (caughtUp(st, e)) ended[e.sig] = "landed";
        else if (Date.now() - e.at >= 60_000) ended[e.sig] = "unknown";
        else keep.push(e);
      }
      pending.current = keep;
      setLastBuy((prev) => (prev && ended[prev.sig] ? { ...prev, status: ended[prev.sig] } : prev));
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
        say("Your wallet is ready with 50.00 play-USDC.");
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
      say("50.00 play-USDC on the way.");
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
      setLastBuy({ ...entry, status: "sent" });
      feel.lockIn();
      setTab("Play");
      setTimeout(refresh, 1500);
      setTimeout(refresh, 5000);
    } catch (e) {
      say(
        e.message.includes("RoundLocked")
          ? "That vault closed before your ticket arrived. No play-USDC was taken, and your calls are kept for the next one."
          : `${e.message}. No play-USDC was taken, and your calls are still set.`,
        "bad",
      );
    } finally {
      setStep(null);
    }
  }

  // Lock and Tail queue the ticket for a few seconds with Undo, then send it. The wait shrinks
  // (or goes) when the vault is about to close, so Undo never costs anyone their ticket.
  const send = useRef(null);
  send.current = onBuy;
  const queuedRef = useRef(null);
  queuedRef.current = queued;
  function queueBuy(args) {
    if (queuedRef.current) return;
    const r = s.taking.find((x) => x.id === args.roundId);
    const wait = Math.min(UNDO_SECS, Math.floor((r?.lock ?? 0) - now - 8));
    if (wait < 1) return onBuy(args);
    const id = setTimeout(() => {
      setQueued(null);
      send.current(args);
    }, wait * 1000);
    setQueued({ args, id, wait, until: Date.now() + wait * 1000 });
  }
  function undoBuy() {
    const q = queuedRef.current;
    if (!q) return;
    clearTimeout(q.id);
    setQueued(null);
    say("Cancelled. Nothing was paid, and your calls are still set.");
  }
  useEffect(() => {
    const esc = (e) => e.key === "Escape" && queuedRef.current && (e.preventDefault(), undoBuy());
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function onShare(t) {
    const url = `${location.origin}${location.pathname}?tail=${owner}-${t.picks}`;
    try {
      // Phones get the share sheet; on a computer a copied link is what people expect.
      if (dev.mobile && navigator.share)
        await navigator.share({
          title: "Tail my Safecrack ticket",
          text: t.roundId ? `My five calls for Safecrack vault #${t.roundId}. Tail my ticket:` : "My five calls on Safecrack. Tail my ticket:",
          url,
        });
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
  const target = s ? targetOf(s, now) : null;

  return (
    <div className={`app tab-${tab.toLowerCase()}`}>
      <header className="top">
        <div className="top-in">
          <Brand />
          <nav className="tabs" aria-label="Main">
            {TABS.map((t) => (
              <button key={t} className="tab" aria-current={t === tab ? "page" : undefined} onClick={() => setTab(t)}>
                <Icon name={t} />
                <span>{TAB_LABEL[t]}</span>
              </button>
            ))}
          </nav>
          <div className="top-end">
            {canInstall && (
              <button className="btn btn-ghost btn-small install" onClick={install}>
                Install
              </button>
            )}
            <button className="icon-btn theme-btn" aria-pressed={shownTheme === "dark"} onClick={theme.toggle} title="Light or dark">
              <Icon name="Sun" className="icon-sun" />
              <Icon name="Moon" className="icon-moon" />
              <span className="visually-hidden">Dark theme</span>
            </button>
            <button className="icon-btn" aria-pressed={sound} onClick={toggleSound} title={sound ? "Sound on" : "Sound off"}>
              <Icon name={sound ? "SoundOn" : "SoundOff"} />
              <span className="visually-hidden">Sound and vibration</span>
            </button>
            <button className="balance" onClick={() => setTab("You")} aria-label={`Balance ${money(me?.usdc ?? 0)}`}>
              <span className="num">{usdc(me?.usdc ?? 0)}</span>
              <span className="balance-unit">play-USDC</span>
            </button>
          </div>
        </div>
      </header>

      {!s && !err && (
        <div className="skeleton" aria-label="Loading">
          <div className="sk sk-wide" />
          <div className="sk sk-rail" />
        </div>
      )}
      {err && !s && (
        <div className="offline" role="alert">
          <Vault />
          <p>Can't reach the Safecrack vault server right now.</p>
          <button className="btn btn-ghost" onClick={refresh}>
            Try again
          </button>
        </div>
      )}

      {s && (
        <main className="main">
          {funding === "working" && <p className="note">Setting up your wallet with 50.00 play-USDC…</p>}
          {funding?.startsWith("failed") && (
            <div className="note bad" role="alert">
              Couldn't fund your wallet ({funding.slice(8)}).{" "}
              <button className="btn-link" onClick={onFaucet} disabled={busy}>
                Try again
              </button>
            </div>
          )}
          {tab === "Play" && (
            <div className="play">
              <Strip s={s} now={now} />
              <Play
                s={s}
                me={me}
                now={now}
                target={target}
                onBuy={queueBuy}
                queued={queued}
                onUndo={undoBuy}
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
              <Rail s={s} now={now} draft={draft} />
            </div>
          )}
          {tab === "Tail" && <Tail s={s} me={me} target={target} onBuy={queueBuy} queued={queued} onUndo={undoBuy} step={step} shared={shared} onShare={onShare} draft={draft} />}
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
        </main>
      )}

      {s && reveal && <Reveal key={reveal.round.id} round={reveal.round} s={s} entries={reveal.entries} onClose={closeReveal} />}

      <div className="toast-slot" role="status">
        {toast?.kind === "ok" && (
          <div key={toast.id} className="toast">
            {toast.text}
          </div>
        )}
      </div>
      <div className="toast-slot" role="alert">
        {toast?.kind === "bad" && (
          <div key={toast.id} className="toast bad">
            <span>{toast.text}</span>
            <button className="btn-link" onClick={() => setToast(null)}>
              Dismiss
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
