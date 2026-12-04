// A small copy of the vault dial: the scale turns and settles under the fixed brass pointer,
// the same motion as the vault door's dial. Still when the player prefers reduced motion.

const TICKS = Array.from({ length: 24 }, (_, i) => i * 15);

export function Dial({ size = 36 }: { size?: number }) {
  return (
    <svg className="p-dial" viewBox="0 0 40 40" width={size} height={size} aria-hidden="true">
      <circle cx="20" cy="20" r="18" className="p-dial-face" />
      <g className="p-dial-scale">
        {TICKS.map((a) => (
          <line
            key={a}
            x1="20"
            y1={a % 90 === 0 ? 4.5 : 5.5}
            x2="20"
            y2="8.5"
            transform={`rotate(${a} 20 20)`}
            className={a % 90 === 0 ? "t-long" : undefined}
          />
        ))}
      </g>
      <circle cx="20" cy="20" r="6" className="v-hub" />
      <path d="M20 4.5 l-3 -4 h6 z" className="v-index" />
    </svg>
  );
}
