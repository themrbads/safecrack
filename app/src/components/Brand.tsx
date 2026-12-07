import { LOCKUP, SYMBOL, WORD } from "../lib/logo";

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
      <span className="badge">Devnet</span>
    </a>
  );
}
