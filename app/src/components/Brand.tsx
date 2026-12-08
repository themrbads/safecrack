import { LOCKUP, SYMBOL, WORD } from "../lib/logo";

// The full lockup on wider screens; on a narrow phone only the mark, so the header's buttons
// (bell, assistant, theme, sound, level, balance) still fit in 400 px.
export function Brand() {
  return (
    <a className="brand" href={import.meta.env.BASE_URL} aria-label="Safecrack Devnet, about">
      <svg className="lockup" viewBox={LOCKUP.viewBox} fill="currentColor" aria-hidden="true">
        <g transform={LOCKUP.symbol}>
          <path d={SYMBOL.sm.ring} />
          <path className="idx" d={SYMBOL.sm.index} />
        </g>
        <path transform={LOCKUP.word} d={WORD} />
      </svg>
      <svg className="lockup brand-mark" viewBox="0 0 64 64" fill="currentColor" aria-hidden="true">
        <path d={SYMBOL.sm.ring} />
        <path className="idx" d={SYMBOL.sm.index} />
      </svg>
      <span className="badge">Devnet</span>
    </a>
  );
}
