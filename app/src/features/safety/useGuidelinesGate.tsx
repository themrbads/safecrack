// Before a first chat message, post, DM or join, call `ensure()`. It resolves true when the
// player has accepted the current guidelines (asking them if not) and false if they cancel.
//   const { ensure, dialog } = useGuidelinesGate();
//   if (!(await ensure())) return;
//   ... send ...
//   return <>{dialog}...</>
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { GUIDELINES_VERSION } from "../../../../packages/shared/src/safety";
import { GUIDELINES } from "./guidelines";
import { sapi } from "./api";
import "./safety.css";

let accepted = false;

/** The dialog only; the hook below decides when it shows. */
export function GuidelinesDialog({ onAccept, onCancel }: { onAccept: () => Promise<void>; onCancel: () => void }) {
  const head = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => head.current?.focus(), []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [onCancel]);
  return (
    <div className="sheet-wrap">
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="gl-h">
        <h2 id="gl-h" ref={head} tabIndex={-1}>
          Before you join in
        </h2>
        <ol className="rules-list">
          {GUIDELINES.map((g) => (
            <li key={g.title}>
              <b>{g.title}.</b> {g.body}
            </li>
          ))}
        </ol>
        {error && (
          <p className="note bad" role="alert">
            {error}
          </p>
        )}
        <div className="row-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                await onAccept();
              } catch (e) {
                setError(e instanceof Error ? e.message : "Couldn't save that. Try again.");
                setBusy(false);
              }
            }}
          >
            I agree
          </button>
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}

export function useGuidelinesGate(): { ensure: () => Promise<boolean>; dialog: ReactNode } {
  const [open, setOpen] = useState(false);
  const waiting = useRef<((ok: boolean) => void) | null>(null);

  const finish = useCallback((ok: boolean) => {
    setOpen(false);
    waiting.current?.(ok);
    waiting.current = null;
  }, []);

  const ensure = useCallback(async () => {
    if (accepted) return true;
    const state = await sapi<{ accepted: boolean }>("/safety/guidelines");
    if (state.accepted) {
      accepted = true;
      return true;
    }
    return new Promise<boolean>((resolve) => {
      waiting.current = resolve;
      setOpen(true);
    });
  }, []);

  const dialog = open ? (
    <GuidelinesDialog
      onCancel={() => finish(false)}
      onAccept={async () => {
        await sapi("/safety/guidelines", "POST", { version: GUIDELINES_VERSION });
        accepted = true;
        finish(true);
      }}
    />
  ) : null;
  return { ensure, dialog };
}
