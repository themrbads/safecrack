import { useEffect, useRef, useState } from "react";
import { Figure } from "../../components/Figure";
import { money, plural, usdc } from "../../lib/format";
import type { GameState, Round } from "../../lib/types";

/** The pot of the next vault to lock: snaps to the new value and shows what just came in. */
export function Pot({ s, round }: { s: GameState; round: Round | undefined }) {
  const pot = s.pool.carry + (round?.stakes ?? 0);
  // Coalesce quick changes (a burst of tickets between polls) into one "+" chip.
  const prev = useRef(pot);
  const [bump, setBump] = useState<{ v: number; id: number } | null>(null);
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
