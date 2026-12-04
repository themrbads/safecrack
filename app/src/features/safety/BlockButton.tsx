// Block or unblock one player. Blocking is quiet: they aren't told, and nothing they send reaches you.
import { useState } from "react";
import { sapi } from "./api";
import "./safety.css";

export function BlockButton({
  wallet,
  blocked = false,
  onChange,
  className = "btn btn-ghost btn-small",
}: {
  wallet: string;
  blocked?: boolean;
  onChange?: (blocked: boolean) => void;
  className?: string;
}) {
  const [on, setOn] = useState(blocked);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const go = async (next: boolean) => {
    setBusy(true);
    setError("");
    try {
      await sapi(`/blocks/${wallet}`, next ? "POST" : "DELETE");
      setOn(next);
      setAsking(false);
      onChange?.(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't do that. Try again.");
    } finally {
      setBusy(false);
    }
  };

  if (asking) {
    return (
      <span className="inline-ask" role="group" aria-label="Confirm block">
        <span className="fine">They won't see that you blocked them.</span>
        <button type="button" className={className} disabled={busy} onClick={() => go(true)}>
          Block
        </button>
        <button type="button" className="btn-link" onClick={() => setAsking(false)}>
          Cancel
        </button>
        {error && <span role="alert">{error}</span>}
      </span>
    );
  }
  return (
    <>
      <button type="button" className={className} disabled={busy} onClick={() => (on ? go(false) : setAsking(true))}>
        {on ? "Unblock" : "Block"}
      </button>
      {error && <span role="alert">{error}</span>}
    </>
  );
}
