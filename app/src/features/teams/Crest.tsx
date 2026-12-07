// The team crest: a preset colour and a preset emblem (no uploads). Feature-only artwork.
import type { TeamColour, TeamEmblem } from "@safecrack/shared/teams";

const EMBLEMS: Record<TeamEmblem, string> = {
  vault: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z M12 3v3.5",
  bolt: "M13 3L5 14h6l-1 7 8-11h-6z",
  shield: "M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z",
  crown: "M4 18h16 M4 18L3 7l5 4 4-6 4 6 5-4-1 11",
  star: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z",
  flame: "M12 3c1 4 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-9z",
  wave: "M3 9c3-3 6 3 9 0s6 3 9 0 M3 15c3-3 6 3 9 0s6 3 9 0",
  leaf: "M5 19C5 10 10 5 19 5c0 9-5 14-14 14z M5 19l8-8",
  gem: "M7 4h10l4 5-9 11L3 9z M3 9h18 M9 4l3 5 3-5",
  key: "M8 15a4 4 0 1 1 3.5-6H21v3h-2v2h-3v-2h-4.5A4 4 0 0 1 8 15z",
  target: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 12h.01",
  compass: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M15.5 8.5l-2 5-5 2 2-5z",
};

export const COLOUR_LABELS: Record<TeamColour, string> = {
  ember: "Ember",
  ocean: "Ocean",
  forest: "Forest",
  violet: "Violet",
  rose: "Rose",
  gold: "Gold",
  slate: "Slate",
  mint: "Mint",
};

export const EMBLEM_LABELS: Record<TeamEmblem, string> = {
  vault: "Vault",
  bolt: "Bolt",
  shield: "Shield",
  crown: "Crown",
  star: "Star",
  flame: "Flame",
  wave: "Wave",
  leaf: "Leaf",
  gem: "Gem",
  key: "Key",
  target: "Target",
  compass: "Compass",
};

export function Crest({ colour, emblem, size = "md" }: { colour: TeamColour; emblem: TeamEmblem; size?: "sm" | "md" | "lg" }) {
  return (
    <span className="tm-crest" data-colour={colour} data-size={size} aria-hidden="true">
      {/* biome-ignore lint/a11y/noSvgWithoutTitle: decorative, the crest is aria-hidden */}
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d={EMBLEMS[emblem]} />
      </svg>
    </span>
  );
}
