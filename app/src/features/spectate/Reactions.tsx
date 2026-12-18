// Six fixed reactions. A tap sends one frame (at most one a second); the room answers once every
// 5 seconds with the counts of everyone, and nothing is stored. Signed-out viewers see the counts
// but cannot send.
import { SPECTATE_EMOJI, type SpectateEmoji } from "@safecrack/shared/spectate";
import { useState } from "react";
import { Button, Notice } from "../../components/ui";
import "./spectate.css";

export function Reactions({
  counts,
  canReact,
  onReact,
}: {
  counts: Partial<Record<SpectateEmoji, number>>;
  canReact: boolean;
  onReact: (emoji: SpectateEmoji) => boolean;
}) {
  const [cooling, setCooling] = useState(false);
  const entries = SPECTATE_EMOJI.filter((e) => (counts[e] ?? 0) > 0);
  const tap = (e: SpectateEmoji) => {
    if (cooling) return;
    if (onReact(e)) {
      setCooling(true);
      setTimeout(() => setCooling(false), 1000);
    }
  };
  return (
    <div>
      <div className="sp-reactions" role="toolbar" aria-label="Reactions">
        {SPECTATE_EMOJI.map((e) => (
          <Button
            key={e}
            variant="secondary"
            className="sp-react"
            disabled={!canReact || cooling}
            onClick={() => tap(e)}
            aria-label={`React ${e}`}
          >
            {e}
          </Button>
        ))}
      </div>
      <p className="sp-burst" aria-live="polite">
        {entries.length ? (
          entries.map((e) => (
            <span key={`${e}${counts[e]}`}>
              {e} {counts[e]}
            </span>
          ))
        ) : (
          <span>Reactions from everyone watching show up here.</span>
        )}
      </p>
      {!canReact && <Notice tone="info">Sign in to react and comment.</Notice>}
    </div>
  );
}
