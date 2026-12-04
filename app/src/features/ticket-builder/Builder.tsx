import { type CSSProperties, useEffect, useRef, useState } from "react";
import { DraftPins } from "../../components/Pins";
import { Vault } from "../../components/Vault";
import type { BuyStep } from "../../lib/chain";
import * as feel from "../../lib/feel";
import { mmss, money, plural, two } from "../../lib/format";
import {
  EMPTY,
  HANDOFF,
  LAST_CALL,
  applyPick,
  holds,
  legHelp,
  liveCalls,
  nestedWith,
  pinOff,
  toMask,
  yesShare,
  type Target,
} from "../../lib/game";
import type { BuyArgs, Draft, GameState, Player } from "../../lib/types";
import type { Funding, LastBuy, Queued } from "../../state/ui";
import { BuyTrack } from "./BuyTrack";
import { Pending } from "./Pending";
import { Receipt } from "./Receipt";
import { useMilestones } from "./useMilestones";
import "../modes/modes.css";

export interface BuilderProps {
  s: GameState;
  me: Player | null;
  now: number;
  target: Target;
  onBuy: (args: BuyArgs) => void;
  queued: Queued | null;
  onUndo: () => void;
  step: BuyStep | null;
  lastBuy: LastBuy | null;
  onShare: (t: LastBuy) => void;
  onAnother: () => void;
  funding: Funding;
  onFaucet: () => void;
  busy: boolean;
  firstVisit: boolean;
  draft: Draft;
  setDraft: (d: Draft) => void;
  input: "touch" | "mouse";
  /** Name of a connected wallet, so the buy track can say "Approve in Phantom". */
  wallet?: string;
  /** Hears when the fifth call is set. */
  onBuilt?: (picks: number) => void;
}

/** The round id shown in the head, animated when the target vault hands off to the next one. */
function useHandoff(roundId: number | undefined) {
  const prev = useRef(roundId);
  const [rolled, setRolled] = useState(false);
  useEffect(() => {
    if (prev.current !== undefined && roundId !== undefined && roundId !== prev.current) {
      setRolled(true);
      const id = setTimeout(() => setRolled(false), 1200);
      prev.current = roundId;
      return () => clearTimeout(id);
    }
    prev.current = roundId;
  }, [roundId]);
  return rolled;
}

export function Builder({
  s,
  me,
  now,
  target,
  onBuy,
  queued,
  onUndo,
  step,
  lastBuy,
  onShare,
  onAnother,
  funding,
  onFaucet,
  busy,
  firstVisit,
  draft,
  setDraft,
  input,
  wallet,
  onBuilt,
}: BuilderProps) {
  const { round, handoff } = target;
  const [help, setHelp] = useState<number | null>(null);
  // Switched-off calls (beginner vaults) are pinned to "no" and skipped everywhere below.
  const calls = liveCalls(s.pool.legs);
  const picks = pinOff(draft, calls.off);
  const n = calls.count;
  const spoken = useMilestones(s.taking[0], now);
  const rolled = useHandoff(round?.id);
  // Keyboard: Y or N sets the next call, Backspace clears the last one, Enter locks the ticket.
  // The handler is refreshed every render, so it always sees the current picks.
  const keys = useRef<((e: KeyboardEvent) => void) | null>(null);
  keys.current = null;
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current?.(e);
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
  if (lastBuy && mineIn)
    return <Receipt s={s} me={me} now={now} lastBuy={lastBuy} round={mineIn} onShare={onShare} onAnother={onAnother} />;

  const picked = calls.live.filter((i) => picks[i] !== null).length;
  const ready = picked === n;
  const mask = toMask(picks);
  const owned = ready && holds(s, me?.address, round.id, mask);
  const broke = !!me && me.usdc < s.pool.stake;
  const buying = step !== null || !!queued;
  const already = ready ? (round.pickCounts[mask] ?? 0) : 0;
  const nextUp = calls.live.find((i) => picks[i] === null) ?? -1;
  const left = round.lock - now;
  const set = (i: number, v: boolean) => {
    if (picks[i] === v || calls.isOff(i)) return; // pressing the chosen key again keeps the pick
    feel.tick(v);
    const next = applyPick(picks, s.pool.legs, i, v);
    setDraft(next);
    if (picked < n && next.every((p) => p !== null)) onBuilt?.(toMask(next));
  };
  // "done" means the faucet sent it but the balance hasn't shown up yet: don't offer it twice.
  const funds = funding === "working" || funding === "done" || busy;
  const canBuy = ready && !owned && !buying && !broke;
  keys.current = (e) => {
    const t = e.target as Element | null;
    if (e.metaKey || e.ctrlKey || e.altKey || t?.closest?.("input, textarea, select")) return;
    const k = e.key.toLowerCase();
    if ((k === "y" || k === "n") && nextUp >= 0 && !buying) {
      e.preventDefault();
      set(nextUp, k === "y");
    } else if (k === "backspace" && picked > 0 && !buying) {
      e.preventDefault();
      const last = calls.live.findLast((j) => picks[j] !== null) ?? -1;
      setDraft(picks.map((p, j) => (j === last ? null : p)));
    } else if (k === "enter" && canBuy && !t?.closest?.("button, a")) {
      e.preventDefault();
      onBuy({ roundId: round.id, picks: mask });
    }
  };

  return (
    <section aria-labelledby="play-h" className={`builder ${rolled ? "is-handoff" : ""}`}>
      <div className="builder-head">
        <div>
          <span key={round.id} className={`label ${rolled ? "handoff-in" : ""}`}>
            Vault #{round.id}
          </span>
          <h2 id="play-h">Set {n === 5 ? "five" : n === 3 ? "three" : n} calls</h2>
        </div>
        <div className="progress" aria-live="polite">
          <span className="notches" aria-hidden="true">
            {calls.live.map((i) => (
              <i key={i} className={picks[i] === null ? "" : "on"} />
            ))}
          </span>
          <span className="num">
            {picked} of {n} set
          </span>
        </div>
      </div>
      {handoff ? (
        <p className="note signal handoff-note" role="status">
          Vault #{handoff.id} is closing. Your ticket goes into vault #{round.id}.
        </p>
      ) : (
        left < LAST_CALL && (
          <p className="note signal">
            Vault #{round.id} closes in <span className="num">{mmss(left)}</span>. A ticket set in the last {HANDOFF} seconds goes into the
            next vault.
          </p>
        )
      )}
      {firstVisit && !handoff && left >= LAST_CALL && (
        <p className="coach">
          Each call is a yes-or-no on where prices go before this vault settles. Get all five right and you split the pot.
        </p>
      )}
      {calls.live.some((i) => nestedWith(s.pool.legs, i).smaller.length > 0) && (
        <p className="help nested-note">
          The "moves more than" calls are nested: a big move is also a smaller one. Saying yes to one sets the smaller ones to yes, and no
          sets the bigger ones to no.
        </p>
      )}
      <ol className="calls">
        {s.pool.legs.map((leg, i) => {
          const lean = yesShare(round, i);
          const p = picks[i];
          if (calls.isOff(i))
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: the five calls are positional
              <li key={i} className="call is-off" aria-label={`Call ${i + 1} is off in this vault`}>
                <span className="call-n num" aria-hidden="true">
                  {two(i)}
                </span>
                <div className="call-q">
                  <b>Off in this vault</b>
                  <p className="help">{legHelp(leg, s.assets)}</p>
                </div>
              </li>
            );
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: the five calls are positional
            <li key={i} className={`call ${p === null ? "" : "is-set"} ${i === nextUp ? "is-next" : ""}`}>
              <span className="call-n num" aria-hidden="true">
                {two(i)}
              </span>
              <div className="call-q">
                <b id={`leg-${i}`}>{leg.label}?</b>
                <div className="call-meta">
                  <button
                    type="button"
                    className="btn-link help-btn"
                    aria-expanded={help === i}
                    aria-controls={`help-${i}`}
                    onClick={() => setHelp(help === i ? null : i)}
                  >
                    What counts as yes
                  </button>
                  {lean !== null && (
                    <span className="lean">
                      <span className="lean-bar" style={{ "--yes": `${lean}%` } as CSSProperties} aria-hidden="true" />
                      <span className="num">
                        {lean}% of {round.tickets} said yes
                      </span>
                    </span>
                  )}
                </div>
                {help === i && (
                  <p className="help" id={`help-${i}`}>
                    {legHelp(leg, s.assets)}
                  </p>
                )}
              </div>
              {/* biome-ignore lint/a11y/useSemanticElements: a labelled pair of toggle buttons, not a form */}
              <div className="keys" role="group" aria-labelledby={`leg-${i}`}>
                {[true, false].map((v) => (
                  <button type="button" key={String(v)} className="key" aria-pressed={p === v} disabled={buying} onClick={() => set(i, v)}>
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
              ? `${n - picked} still to set`
              : owned
                ? "You already hold this ticket"
                : already
                  ? `${plural(already, "ticket")} already on these calls`
                  : "Nobody has these calls yet"}
          </span>
          {picked > 0 && !buying && (
            <button type="button" className="btn-link" onClick={() => setDraft(EMPTY)}>
              Clear
            </button>
          )}
        </div>
        {queued ? (
          <Pending queued={queued} onUndo={onUndo} cut={s.pool.posterCutBps / 100} />
        ) : step !== null ? (
          <BuyTrack step={step} wallet={wallet} />
        ) : broke ? (
          <button type="button" className="btn btn-primary btn-wide" disabled={funds} onClick={onFaucet}>
            {funds ? "Adding your play-USDC…" : "Add 50 play-USDC, free"}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-wide lock-btn"
            disabled={!ready || owned}
            onClick={() => onBuy({ roundId: round.id, picks: mask })}
          >
            {!ready
              ? `Set ${n - picked} more ${n - picked === 1 ? "call" : "calls"}`
              : owned
                ? "Already in this vault"
                : `Lock ticket · ${money(s.pool.stake)}`}
          </button>
        )}
        {input === "mouse" && (
          <p className="kbd-hint" aria-hidden="true">
            <kbd>Y</kbd> <kbd>N</kbd> set the next call · <kbd>⌫</kbd> clear last · <kbd>Enter</kbd> lock · <kbd>Esc</kbd> cancel a lock
          </p>
        )}
      </div>
      <p className="fine rules">
        {n === 5 ? "All five" : `All ${n} live calls`} right splits the pot. If nobody gets them all, it carries over to the next vault.
        Network fees are on us.
      </p>
      <span className="visually-hidden" role="status">
        {spoken}
      </span>
    </section>
  );
}
