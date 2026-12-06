// The sign-up sheet: the entry checks, a note about prizes on chain, and one confirm button.
// Same sheet frame as the report sheet (sheet-wrap + sheet): focus goes to the heading, Escape closes.
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useUi } from "../../state/ui";
import { registerFor, type RuleCheck, TournamentError, type TournamentView, type TournamentYou, withSignIn } from "./api";
import { prizeText } from "./logic";
import { signIn } from "./parts";

export function Checks({ checks }: { checks: RuleCheck[] }) {
  return (
    <ul className="tn-checks" aria-label="Entry checks">
      {checks.map((c) => (
        <li key={c.rule} className={c.ok ? "is-ok" : "is-no"}>
          <span className="visually-hidden">{c.ok ? "Passed: " : "Not met: "}</span>
          {c.text}
        </li>
      ))}
    </ul>
  );
}

export function RegisterSheet({ t, you, onClose }: { t: TournamentView; you: TournamentYou; onClose: () => void }) {
  const qc = useQueryClient();
  const [checks, setChecks] = useState<RuleCheck[]>(you.checks);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [onClose]);

  const failing = checks.filter((c) => !c.ok && c.rule !== "signin");
  async function join() {
    setBusy(true);
    setError("");
    try {
      await withSignIn(() => registerFor(t.id), signIn);
      useUi.getState().say(`You're in ${t.title}. Your next vault counts.`);
      await qc.invalidateQueries({ queryKey: ["tournament", t.id] });
      await qc.invalidateQueries({ queryKey: ["tournaments"] });
      onClose();
    } catch (e) {
      if (e instanceof TournamentError && e.details?.checks) setChecks(e.details.checks);
      setError(
        e instanceof TournamentError && e.status === 409
          ? "This tournament is full."
          : e instanceof Error
            ? e.message
            : "Couldn't sign you up. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sheet-wrap">
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="tn-reg-h">
        <h2 id="tn-reg-h" ref={head} tabIndex={-1}>
          Join {t.title}
        </h2>
        <p>
          Your tickets in vaults that lock after you join count toward the points.{" "}
          {t.prizeTotal === "0" ? "This one is for points only, with no cash prize." : `The pot is ${prizeText(t.prizeTotal)}.`}
        </p>
        <Checks checks={checks} />
        {t.prizeTotal !== "0" && (
          <p className="fine">If you win a prize, the payout is public on chain, even when your wallet is hidden on your profile.</p>
        )}
        {error && (
          <p className="note bad" role="alert">
            {error}
          </p>
        )}
        <div className="row-actions">
          <button type="button" className="btn btn-primary" disabled={busy || failing.length > 0} onClick={() => void join()}>
            {busy ? "Joining…" : you.signedIn ? "Join tournament" : "Sign in and join"}
          </button>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {failing.length > 0 ? "Close" : "Not now"}
          </button>
        </div>
      </div>
    </div>
  );
}
