import { useEffect, useRef } from "react";
import { short } from "../../lib/format";
import type { Queued } from "../../state/ui";

/** A ticket waiting to be sent: a draining bar, the seconds left and Undo. Focus moves to
 *  Undo so a keyboard or screen-reader user hears the countdown once and can cancel at once. */
export function Pending({ queued, onUndo, cut }: { queued: Queued; onUndo: () => void; cut: number | null }) {
  const undo = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    undo.current?.focus({ focusVisible: false } as FocusOptions);
  }, []);
  const left = Math.max(1, Math.ceil((queued.until - Date.now()) / 1000));
  const poster = queued.args.poster;
  return (
    <div className="pending">
      <span className="pending-bar" aria-hidden="true">
        <i style={{ animationDuration: `${queued.wait}s` }} />
      </span>
      <span className="pending-text" aria-hidden="true">
        {poster ? (
          <>
            Tailing <span data-addr>{short(poster)}</span> in
          </>
        ) : (
          "Locking your ticket in"
        )}{" "}
        <b className="num">{left}</b>
        {poster && cut != null && <span className="fine"> If it wins, {cut}% of your share goes to them.</span>}
      </span>
      <button
        type="button"
        ref={undo}
        className="btn btn-ghost btn-small"
        onClick={onUndo}
        aria-label={`Undo. ${poster ? "This tail" : "Your ticket"} sends in ${queued.wait} seconds${poster && cut != null ? `, and if it wins ${cut}% of your share goes to the player you tail` : ""}.`}
      >
        Undo
      </button>
    </div>
  );
}
