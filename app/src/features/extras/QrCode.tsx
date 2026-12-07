// A QR code drawn as one SVG path. No library, no network. It is a picture of a link, so it has a
// text name and the link is shown next to it for anyone who can't scan.
import { useMemo } from "react";
import { encodeQr, qrPath } from "./qr";
import "./extras.css";

export function QrCode({ text, label }: { text: string; label: string }) {
  const art = useMemo(() => {
    try {
      return qrPath(encodeQr(text));
    } catch {
      return null;
    }
  }, [text]);
  if (!art) return null;
  return (
    <div className="ex-qr">
      <svg viewBox={`0 0 ${art.box} ${art.box}`} role="img" aria-label={label} shapeRendering="crispEdges">
        <path d={art.d} />
      </svg>
    </div>
  );
}
