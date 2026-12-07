// Avatar presets: the five-arc Safecrack ring with the brass index, in twelve brand tints, chosen
// by id (`ring-0`..`ring-11`, packages/shared/src/handles.ts). No uploads (ADR 0010).

import { SYMBOL } from "../../lib/logo";

/** Hue per preset (OKLCH). 0 is the logo's own ink blue; the rest step around the wheel. */
const HUES = [255, 162, 35, 78, 300, 200, 20, 120, 230, 330, 100, 0];

export const avatarIndex = (id: string) => {
  const n = Number(/^ring-(\d+)$/.exec(id)?.[1]);
  return Number.isInteger(n) && n >= 0 && n < HUES.length ? n : 0;
};

export function Avatar({ id, size = 48, label }: { id: string; size?: number; label?: string }) {
  const hue = HUES[avatarIndex(id)];
  return (
    <svg
      className="avatar"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <circle cx="32" cy="32" r="32" fill={`oklch(0.93 0.035 ${hue})`} />
      <g transform="translate(6.4 6.4) scale(0.8)">
        <path d={SYMBOL.sm.ring} fill={`oklch(0.48 0.12 ${hue})`} />
        <path d={SYMBOL.sm.index} fill="var(--brass)" />
      </g>
    </svg>
  );
}

export const AVATAR_COUNT = HUES.length;
