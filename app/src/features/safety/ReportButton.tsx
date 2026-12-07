// "Report" on a post, message or profile. Opens a small sheet: a reason, an optional note.
// The reporter is never shown to the person reported.
import { useEffect, useRef, useState } from "react";
import { REASON_CODES, REPORT_NOTE_MAX } from "../../../../packages/shared/src/safety";
import { REASON_LABELS, sapi } from "./api";
import "./safety.css";

export function ReportButton({
  targetKind,
  targetId,
  className = "btn btn-ghost btn-small",
}: {
  targetKind: "post" | "message" | "community" | "profile" | "team";
  targetId: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState("");
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (open) head.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [open]);

  const close = () => {
    setOpen(false);
    setState("idle");
    setError("");
    setReason("");
    setNote("");
  };

  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        Report
      </button>
      {open && (
        <div className="sheet-wrap">
          <form
            className="sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="rp-h"
            onSubmit={async (e) => {
              e.preventDefault();
              setState("busy");
              setError("");
              try {
                await sapi("/reports", "POST", { targetKind, targetId, reason, note: note.trim() || undefined });
                setState("done");
              } catch (err) {
                setError(err instanceof Error ? err.message : "Couldn't send that. Try again.");
                setState("idle");
              }
            }}
          >
            <h2 id="rp-h" ref={head} tabIndex={-1}>
              Report this
            </h2>
            {state === "done" ? (
              <>
                <p role="status">Thanks. A moderator will look. They won't tell the other person it was you.</p>
                <button type="button" className="btn btn-primary" onClick={close}>
                  Done
                </button>
              </>
            ) : (
              <>
                <fieldset className="reasons">
                  <legend>What's wrong?</legend>
                  {REASON_CODES.map((r) => (
                    <label key={r}>
                      <input type="radio" name="reason" value={r} checked={reason === r} onChange={() => setReason(r)} />
                      <span>{REASON_LABELS[r]}</span>
                    </label>
                  ))}
                </fieldset>
                <div className="field">
                  <label htmlFor="rp-note">Anything else? (optional)</label>
                  <textarea id="rp-note" rows={3} maxLength={REPORT_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} />
                </div>
                {error && (
                  <p className="note bad" role="alert">
                    {error}
                  </p>
                )}
                <div className="row-actions">
                  <button type="submit" className="btn btn-primary" disabled={!reason || state === "busy"}>
                    Send report
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={close}>
                    Cancel
                  </button>
                </div>
              </>
            )}
          </form>
        </div>
      )}
    </>
  );
}
