import "./share.css";
import { useEffect, useRef, useState } from "react";
import type { ShareChannel } from "@safecrack/shared/share";
import { useFlag } from "../../lib/flags";
import { cardUrl, channels, shareTo, useShareSheet } from "./useShare";

const LABEL: Record<ShareChannel, string> = {
  native: "Share…",
  x: "Post on X",
  telegram: "Telegram",
  discord: "Copy for Discord",
  copy: "Copy link",
};

/** The share sheet. Mounted once in the app shell; renders nothing while the flag is off. */
export function ShareSheet() {
  const on = useFlag("sharing");
  const target = useShareSheet((s) => s.target);
  const close = useShareSheet((s) => s.close);
  const box = useRef<HTMLDivElement>(null);
  const [cardOk, setCardOk] = useState(true);
  useEffect(() => {
    if (target) {
      setCardOk(true);
      box.current?.focus();
    }
  }, [target]);
  if (!on || !target) return null;
  const card = cardUrl(target);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the backdrop closes on click; Escape and the Close button do the same
    <div className="sheet-wrap" onKeyDown={(e) => e.key === "Escape" && close()} onClick={(e) => e.target === e.currentTarget && close()}>
      <div ref={box} tabIndex={-1} className="sheet share-sheet" role="dialog" aria-modal="true" aria-labelledby="share-h">
        <div className="sheet-top">
          <h2 id="share-h">{target.title}</h2>
          <button type="button" className="btn-link" onClick={close}>
            Close
          </button>
        </div>
        {card && cardOk && <img className="share-card" src={card} alt="" width={1200} height={630} onError={() => setCardOk(false)} />}
        <p className="share-text">{target.text}</p>
        <div className="share-channels">
          {channels().map((ch) => (
            <button
              key={ch}
              type="button"
              className={`btn ${ch === "copy" ? "btn-primary" : "btn-ghost"}`}
              data-channel={ch}
              onClick={() => void shareTo(ch, target)}
            >
              {LABEL[ch]}
            </button>
          ))}
        </div>
        <label className="share-link">
          <span className="visually-hidden">Link</span>
          <input readOnly value={target.url} onFocus={(e) => e.currentTarget.select()} className="mono" />
        </label>
      </div>
    </div>
  );
}
