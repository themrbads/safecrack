import { useEffect, useRef, useState } from "react";
import { Vault } from "../../components/Vault";
import * as feel from "../../lib/feel";
import { money, plural, two, usdc } from "../../lib/format";
import { FIVE, bit, outcome, reducedMotion } from "../../lib/game";
import type { Lamp } from "../../lib/vault";
import type { GameState, HistoryEntry, Round } from "../../lib/types";

/** How long call `shown` waits before it lands: about 0.7 s, the last a beat longer,
 *  and 40% of that once a call has missed (the outcome is known by then). */
export const revealDelay = (shown: number, missed: boolean) => (shown === 4 ? 1000 : 700) * (missed ? 0.4 : 1);

/**
 * A vault you played has settled: its five results land one by one against your best ticket.
 * The result is already final on chain; the pacing only spaces it out. Skip jumps to the end.
 * A hit and a miss move the same way and differ only in what they say.
 */
export function Reveal({
  round,
  s,
  entries,
  onClose,
  onDone,
}: {
  round: Round;
  s: GameState;
  entries: HistoryEntry[];
  onClose: () => void;
  onDone?: (r: { won: number; best: number; voided: boolean }) => void;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const labels = s.pool.legs.map((l) => l.label);
  const outs = entries.map((h) => ({ h, o: outcome(h, s) }));
  const won = outs.reduce((a, { o }) => a + (o.kind === "won" ? o.back : 0), 0);
  const cut = outs.reduce((a, { o }) => a + (o.cut ?? 0), 0);
  const paid = entries.length * s.pool.stake;
  const top = outs.reduce((a, b) => ((b.o.score ?? 0) > (a.o.score ?? 0) ? b : a), outs[0]!);
  const picks = top.h.picks;
  const best = top.o.score ?? 0;
  const voided = round.state === 2;
  const result = round.result ?? 0;
  const instant = voided || reducedMotion();
  const [shown, setShown] = useState(instant ? 5 : 0);
  const done = shown === 5;
  const hitAt = (i: number) => bit(picks, i) === bit(result, i);
  const firstMiss = FIVE.slice(0, shown).findIndex((i) => !hitAt(i));
  const profit = won > paid; // a return at or below what you paid is not a win

  useEffect(() => {
    box.current?.focus();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: steps on `shown` only
  useEffect(() => {
    if (done) return;
    const id = setTimeout(
      () => {
        feel.resolve(hitAt(shown));
        setShown(shown + 1);
      },
      revealDelay(shown, firstMiss >= 0),
    );
    return () => clearTimeout(id);
  }, [shown]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, when the last call lands
  useEffect(() => {
    if (!done) return;
    close.current?.focus();
    if (profit) feel.fanfare();
    onDone?.({ won, best, voided });
  }, [done]);

  const lamps = voided ? [] : FIVE.map((i): Lamp => (i < shown ? (hitAt(i) ? "hit" : "miss") : bit(picks, i) ? "y" : "n"));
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
  const spoken = done
    ? `Vault ${round.id} settled. ${won > 0 ? `${usdc(won)} play-USDC back.` : voided ? "" : "Nothing back."} ${verdict}`
    : "";

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape anywhere in the sheet skips or closes it
    <div className="sheet-wrap" onKeyDown={(e) => e.key === "Escape" && (done ? onClose() : setShown(5))}>
      <div ref={box} tabIndex={-1} className="sheet" role="dialog" aria-modal="true" aria-labelledby="reveal-h">
        <div className="sheet-top">
          <span className="label num">Vault #{round.id}</span>
          <span className="label">{!done ? "Settling" : voided ? "Cancelled" : "Settled"}</span>
        </div>
        <div className="sheet-body">
          <Vault lamps={lamps} progress={voided ? null : shown / 5} className="sheet-door" />
          <div className="sheet-result">
            <h2 id="reveal-h">
              {!done ? (firstMiss >= 0 ? `Missed call ${firstMiss + 1} of 5` : `Settling vault #${round.id}`) : "Your result"}
            </h2>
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
                // biome-ignore lint/suspicious/noArrayIndexKey: the five calls are positional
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
          <button type="button" ref={close} className="btn btn-primary btn-wide" onClick={onClose}>
            Back to the open vault
          </button>
        ) : (
          <button type="button" className="btn btn-ghost btn-wide" onClick={() => setShown(5)}>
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
